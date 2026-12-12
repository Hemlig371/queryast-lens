// Run manually with Node. No files or user databases are opened.
// node tests/analytics.bench.mjs [rows] [repeats] [baseline npm project directory]
// To compare main: npm install --prefix /tmp/lens-old @duckdb/duckdb-wasm@1.33.1-dev57.0 apache-arrow@17.0.0
// node tests/analytics.bench.mjs 5000000 7 /tmp/lens-old
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {tableFromIPC} from 'apache-arrow';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const rows = Number(process.argv[2] ?? 2_000_000);
const repeats = Number(process.argv[3] ?? 7);
const baseline = process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : undefined;
const mode = process.argv.find(arg=>['--node','--native-fixtures','--native-report'].includes(arg)) || '--wasm';
const warmups = 2;
const labels = {scan:'Scan',monthly:'Monthly JOIN',buyers:'DISTINCT',top100:'TOP 100',rolling:'Rolling',pivot:'Pivot',page:'Pagination'};
assert(Number.isSafeInteger(rows) && rows > 0 && rows <= 10_000_000);
assert(Number.isSafeInteger(repeats) && repeats >= 3 && repeats <= 100);

// Different integer multipliers keep input stable across changes to DuckDB's hash().
// Half the purchases come from a small group of frequent customers.
const setup = [
  'SET threads=1',
  `CREATE TABLE customers AS SELECT i::INT AS customer_id, (i%48)::INT AS region,
    CASE WHEN i<12500 THEN 'loyal' WHEN i%5=0 THEN 'business' ELSE 'retail' END AS segment
    FROM range(250000) t(i)`,
  `CREATE TABLE products AS SELECT i::INT AS product_id, (i%120)::INT AS category,
    (100 + i*7919%50000)::INT AS price_cents FROM range(25000) t(i)`,
  `CREATE TABLE sales AS SELECT i::INT AS sale_id,
    (DATE '2023-01-01' + ((i*1095)//${rows})::INT) AS sold,
    ((i*104729 + i//239) % (CASE WHEN i%2=0 THEN 12500 ELSE 250000 END))::INT AS customer_id,
    ((i*7919 + i//127)%25000)::INT AS product_id,
    (1+i*31%7)::TINYINT AS qty, (i%23=0) AS returned, ((i*13 + i//83)%5)::TINYINT AS channel
    FROM range(${rows}) t(i)`,
];

const queries = {
  scan: `SELECT channel, sum(qty) units FROM sales WHERE NOT returned GROUP BY channel ORDER BY channel`,
  monthly: `SELECT date_trunc('month',sold) AS m, region, sum(qty*price_cents) cents
    FROM sales JOIN customers USING(customer_id) JOIN products USING(product_id)
    WHERE NOT returned GROUP BY m, region ORDER BY m, region`,
  buyers: `SELECT date_trunc('month',sold) AS m, count(DISTINCT customer_id) buyers
    FROM sales WHERE NOT returned GROUP BY m ORDER BY m`,
  top100: `SELECT customer_id, sum(qty*price_cents) cents FROM sales JOIN products USING(product_id)
    WHERE NOT returned GROUP BY customer_id ORDER BY cents DESC, customer_id LIMIT 100`,
  rolling: `WITH daily AS (SELECT sold, channel, sum(qty) units FROM sales WHERE NOT returned GROUP BY sold,channel)
    SELECT sold,channel,sum(units) OVER (PARTITION BY channel ORDER BY sold ROWS BETWEEN 27 PRECEDING AND CURRENT ROW) units28
    FROM daily ORDER BY sold,channel`,
  pivot: `SELECT segment, category, sum(qty) FILTER(WHERE channel=0) web,
    sum(qty) FILTER(WHERE channel=1) store, sum(qty) FILTER(WHERE returned) returned_units
    FROM sales JOIN customers USING(customer_id) JOIN products USING(product_id)
    GROUP BY segment,category ORDER BY segment,category`,
  page: `SELECT sale_id,sold,customer_id,product_id,qty FROM sales
    WHERE sold >= DATE '2025-12-01' AND NOT returned ORDER BY sold DESC, sale_id DESC LIMIT 1000`,
};

async function openWasm(req) {
  const d = req('@duckdb/duckdb-wasm/blocking');
  const bundle = name => ({mainModule: req.resolve(`@duckdb/duckdb-wasm/dist/duckdb-${name}.wasm`),mainWorker:''});
  const bundles = d.getJsDelivrBundles().base ? {base:bundle('base')} : {mvp:bundle('mvp'),eh:bundle('eh')};
  const db = await d.createDuckDB(bundles, new d.ConsoleLogger(d.LogLevel.ERROR), d.NODE_RUNTIME);
  await db.instantiate(() => {});
  const conn = db.connect();
  const version = conn.query('SELECT version() AS v').get(0).v;
  for (const sql of setup) conn.query(sql);
  assert.equal(Number(conn.query('SELECT count(*) AS n FROM sales').get(0).n), rows);
  return {version, conn, db, samples:{},
    query: sql=>conn.query(sql).toArray().map(row=>row.toJSON()),
    close:()=>{conn.close();db.reset();}};
}

// The old and new Node drivers both materialize and convert the result in
// process. Neither timing includes HTTP, setup, hashing or comparison.
async function openNode(req, legacy) {
  let conn, close, query;
  if (legacy) {
    const d = req('duckdb');
    const db = new d.Database(':memory:');
    conn = db.connect();
    query = sql=>new Promise((resolve,reject)=>conn.all(sql,(err,result)=>err?reject(err):resolve(result.map(row=>Object.values(row)))));
    close = async()=>{await new Promise((resolve,reject)=>conn.close(err=>err?reject(err):resolve()));await new Promise((resolve,reject)=>db.close(err=>err?reject(err):resolve()));};
  } else {
    const d = req('@duckdb/node-api');
    const db = await d.DuckDBInstance.create(':memory:');
    conn = await db.connect();
    query = async sql=>{
      const result = await conn.run(sql);
      try { return await result.getRowsJson(); } finally { result.closeSync(); }
    };
    close = ()=>{conn.closeSync();db.closeSync();};
  }
  try {
    const version = (await query('SELECT version() AS v'))[0][0];
    for (const sql of setup) await query(sql);
    assert.equal(Number((await query('SELECT count(*) FROM sales'))[0][0]),rows);
    return {version,query,close,samples:{}};
  } catch (error) {await close();throw error;}
}

// Normalize only the known calendar columns, outside the measured section.
// DATE and date_trunc('month', DATE) may arrive as a JS Date, a date
// string or a midnight timestamp, depending on the driver and engine.
const calendarColumns = {monthly:0,buyers:0,rolling:0,page:1};
function calendarValue(value) {
  const text = value instanceof Date ? value.toISOString() : String(value);
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T]00:00:00(?:\.0+)?Z?)?$/.exec(text);
  assert.ok(match, 'Expected calendar date or midnight timestamp: '+text);
  return match[1];
}
function nodeCanonical(name,result) {
  return result.map(row=>row.map((v,i)=>{
    if(v===null)return null;
    if(i===calendarColumns[name])return calendarValue(v);
    if(typeof v==='number')assert.ok(Number.isSafeInteger(v),'Unsafe or non-integral benchmark number: '+v);
    assert.ok(typeof v==='number'||typeof v==='bigint'||typeof v==='string','Unexpected benchmark value: '+String(v));
    return String(v);
  }));
}
// Regression: accept only equivalent calendar values, not non-midnight times.
assert.equal(calendarValue(new Date('2023-01-01T00:00:00Z')),calendarValue('2023-01-01 00:00:00'));
assert.equal(calendarValue('2023-01-01'),calendarValue('2023-01-01 00:00:00'));
assert.throws(()=>calendarValue('2023-01-01 00:00:01'));
assert.notEqual(calendarValue('2023-01-01'),calendarValue('2023-01-02'));
const stable = value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v);
const median = values=>{
  const a=[...values].sort((a,b)=>a-b);
  return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
};
function summary(lines) {
  const report=lines.join('\n')+'\n';
  console.log(report);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,report+'\n');
}
function description(title,versions,n=rows,r=repeats,w=warmups) {
  return ['### '+title,'','Engine versions: '+versions.join(' → ')+
    '; sales rows: '+n+'; customers: 250000; products: 25000; threads: 1; warmups: '+w+'; repetitions: '+r+'.',''];
}
const fixtureDir=process.env.LENS_ARROW_FIXTURE_DIR;

if (mode==='--native-fixtures') {
  assert.ok(fixtureDir,'LENS_ARROW_FIXTURE_DIR required');
  mkdirSync(fixtureDir,{recursive:true});
  const engine=await openWasm(createRequire(import.meta.url));
  try {
    assert.equal(engine.version,'v2.0.1');
    const cases=Object.entries(queries).map(([name,sql])=>({name,sql}));
    writeFileSync(join(fixtureDir,'analytics-bench.json'),JSON.stringify({rows,repeats,warmups,setup,cases}));
    for(const {name,sql} of cases) {
      const bytes=engine.conn.useUnsafe((bindings,handle)=>bindings.runQuery(handle,sql)).slice();
      writeFileSync(join(fixtureDir,'bench-'+name+'.expected.arrow'),bytes);
    }
  } finally {await engine.close();}
} else if (mode==='--native-report') {
  assert.ok(fixtureDir,'LENS_ARROW_FIXTURE_DIR required');
  const spec=JSON.parse(readFileSync(join(fixtureDir,'analytics-bench.json'),'utf8'));
  const timings=JSON.parse(readFileSync(join(fixtureDir,'analytics-bench-native.json'),'utf8'));
  assert.equal(timings.version,'v2.0.1');
  const lines=description('Native DuckDB — execution + Arrow IPC',[timings.version],spec.rows,spec.repeats,spec.warmups);
  lines.push('Comparison: current Native only; reference values from current WASM. No old Native speed comparison.','','| Query | Median, ms |','| --- | ---: |');
  const canonicalArrow=file=>{
    const t=tableFromIPC(readFileSync(file));
    return stable({names:t.schema.fields.map(f=>f.name),rows:t.toArray().map(r=>r.toJSON())});
  };
  for(const {name} of spec.cases) {
    const reference=canonicalArrow(join(fixtureDir,'bench-'+name+'.expected.arrow'));
    for(let i=0;i<spec.repeats+spec.warmups;i++)
      assert.equal(canonicalArrow(join(fixtureDir,`bench-${name}-${i}.native.arrow`)),reference,`Different result: Native ${name} repetition ${i}`);
    const samples=timings.samples[name];
    assert.equal(samples.length,spec.repeats);
    assert.ok(samples.every(x=>Number.isFinite(x)&&x>=0));
    lines.push('| '+labels[name]+' | '+median(samples).toFixed(2)+' |');
  }
  lines.push('','Result equivalence: PASS (all warmups and measured queries).');
  summary(lines);
} else {
  const engines=[];
  const checksums={};
  const references={};
  const results={};
  const req=createRequire(import.meta.url);
  try {
    if(mode==='--node') {
      assert.ok(baseline,'Legacy Node installation directory required');
      engines.push(await openNode(createRequire(resolve(baseline,'package.json')),true));
      assert.equal(engines[0].version,'v1.4.4');
      engines.push(await openNode(req,false));
    } else {
      if(baseline)engines.push(await openWasm(createRequire(resolve(baseline,'package.json'))));
      engines.push(await openWasm(req));
    }
    assert.equal(engines.at(-1).version,'v2.0.1');
    console.log(JSON.stringify({rows,repeats,warmups,threads:1,node:process.version,versions:engines.map(e=>e.version)}));
    for (const [name,sql] of Object.entries(queries)) {
      for (let i=0;i<repeats+warmups;i++) {
        for (const engine of i%2?[...engines].reverse():engines) {
          const start=performance.now();
          const result=await engine.query(sql);
          const elapsed=performance.now()-start;
          const normalized=mode==='--node'?nodeCanonical(name,result):result;
          const json=stable(normalized);
          const checksum=createHash('sha256').update(json).digest('hex');
          if(checksums[name]===undefined) {
            checksums[name]=checksum;
            references[name]=normalized;
          }
          if(checksum!==checksums[name]) {
            const expected=references[name];
            const index=normalized.findIndex((row,j)=>stable(row)!==stable(expected[j]));
            console.error(JSON.stringify({query:name,version:engine.version,expectedRows:expected.length,actualRows:normalized.length,firstDifferentRow:index,expected:index>=0?expected[index]:undefined,actual:index>=0?normalized[index]:undefined},(_,v)=>typeof v==='bigint'?String(v):v));
          }
          assert.equal(checksum,checksums[name],`Different result: ${name} / ${engine.version}`);
          if(i>=warmups)(engine.samples[name]??=[]).push(elapsed);
        }
      }
      const medianMs=engines.map(e=>median(e.samples[name]));
      results[name]=medianMs;
      console.log(JSON.stringify({name,medianMs:medianMs.map(x=>+x.toFixed(2)),checksum:checksums[name]}));
    }
    const lines=description(mode==='--node'?'Express / Node drivers — execution + result conversion (no HTTP)':'WASM — execution + result conversion',engines.map(e=>e.version));
    lines.push(engines.length===2?'| Query | Old, ms | New, ms | New / Old |':'| Query | Median, ms |',
      engines.length===2?'| --- | ---: | ---: | ---: |':'| --- | ---: |');
    for(const [name,ms] of Object.entries(results))lines.push('| '+labels[name]+' | '+ms.map(v=>v.toFixed(2)).join(' | ')+' |'+(ms.length===2?' '+(ms[1]/ms[0]).toFixed(3)+'x |':''));
    lines.push('','Result equivalence: PASS (all warmups and measured queries). Timing is informational only.');
    summary(lines);
  } finally {
    for(const engine of engines.reverse())await engine.close();
  }
}
