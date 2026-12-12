// Run manually with Node. No files or user databases are opened.
// node tests/analytics.bench.mjs [rows] [repeats] [baseline npm project directory]
// To compare main: npm install --prefix /tmp/lens-old @duckdb/duckdb-wasm@1.33.1-dev57.0 apache-arrow@17.0.0
// node tests/analytics.bench.mjs 5000000 7 /tmp/lens-old
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const rows = Number(process.argv[2] ?? 2_000_000);
const repeats = Number(process.argv[3] ?? 7);
const baseline = process.argv[4];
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

async function open(req) {
  const d = req('@duckdb/duckdb-wasm/blocking');
  const bundle = name => ({mainModule: req.resolve(`@duckdb/duckdb-wasm/dist/duckdb-${name}.wasm`),mainWorker:''});
  const bundles = d.getJsDelivrBundles().base ? {base:bundle('base')} : {mvp:bundle('mvp'),eh:bundle('eh')};
  const db = await d.createDuckDB(bundles, new d.ConsoleLogger(d.LogLevel.ERROR), d.NODE_RUNTIME);
  await db.instantiate(() => {});
  const conn = db.connect();
  const version = conn.query('SELECT version() AS v').get(0).v;
  for (const sql of setup) conn.query(sql);
  assert.equal(Number(conn.query('SELECT count(*) AS n FROM sales').get(0).n), rows);
  return {version, conn, db, samples:{}};
}

const engines = [];
const checksums = {};
try {
  if (baseline) engines.push(await open(createRequire(resolve(baseline, 'package.json'))));
  engines.push(await open(createRequire(import.meta.url)));
  console.log(JSON.stringify({rows,repeats,node:process.version,versions:engines.map(e=>e.version)}));
  for (const [name,sql] of Object.entries(queries)) {
    // Two warmups. Alternate the first engine and exclude validation from timing.
    for (let i=0; i<repeats+2; i++) {
      for (const engine of i%2 ? [...engines].reverse() : engines) {
        const start = performance.now();
        const result = engine.conn.query(sql).toArray().map(row=>row.toJSON());
        const elapsed = performance.now()-start;
        const json = JSON.stringify(result, (_,v)=>typeof v==='bigint' ? String(v) : v);
        const checksum = createHash('sha256').update(json).digest('hex');
        checksums[name] ??= checksum;
        assert.equal(checksum, checksums[name], `Different result: ${name} / ${engine.version}`);
        if (i>=2) (engine.samples[name] ??= []).push(elapsed);
      }
    }
    const medianMs = engines.map(e=>{
      const a = [...e.samples[name]].sort((a,b)=>a-b);
      return +((a[Math.floor((repeats-1)/2)]+a[Math.floor(repeats/2)])/2).toFixed(2);
    });
    console.log(JSON.stringify({name,medianMs,checksum:checksums[name]}));
  }
} finally {
  for (const {conn,db} of engines) { conn.close(); db.reset(); }
}
