// Real HTTP routes and real Neo driver. Only the Excel file delivery boundary is stubbed.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ExcelJS from 'exceljs';
import {columnsFromMeta,getResultColumns} from '../src/utils/resultRows.ts';
import {MAX_RESULT_ROWS,rowLimitMessage} from '../src/utils/rowLimit.ts';
import {buildRemoteStatsQuery,parseRemoteStatsRows} from '../src/utils/remoteStats.ts';
import {exportToExcel} from '../src/utils/excelExporter.ts';
import {DEFAULT_EXCEL_SETTINGS} from '../src/types/excelSettings.ts';
import {checkDuckMetadata} from './schemaMetadata.integration.mjs';

const folder = await mkdtemp(join(tmpdir(),'lens-neo-'));
const server = spawn(process.execPath,['--import','tsx','server.ts'],{env:{...process.env,NODE_ENV:'production'},stdio:['ignore','pipe','pipe']});
const exited = once(server,'exit');
let output = '';
server.stdout.on('data',b=>{ output += b; });
server.stderr.on('data',b=>{ output += b; });
const base = 'http://127.0.0.1:3000/api/duckdb/';
async function post(route,body={},status=200) {
  const res = await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  const json = await res.json();
  assert.equal(res.status,status,route+': '+JSON.stringify(json));
  if (status===200) assert.equal(json.success,true);
  else assert.ok(typeof json.error === 'string' && json.error.length);
  return json;
}
async function query(sql) {
  const result = await post('query',{query:sql});
  assert.ok(Array.isArray(result.data) && Array.isArray(result.meta));
  assert.ok(result.meta.every(m=>typeof m.name==='string' && typeof m.type==='string' && m.type.length));
  return result;
}
try {
  for (let i=0;!output.includes('Server running on http://localhost:3000');i++) {
    assert.ok(i<200 && server.exitCode===null,'Express did not start: '+output);
    await delay(100);
  }
  await post('query',{query:'SELECT 1'},400);
  await post('connect',{dbPath:':memory:',config:{threads:1,initSql:'CREATE TABLE init AS SELECT 7 AS n'}});
  assert.equal((await query('SELECT n FROM init')).data[0].n,7);
  await post('configure',{threads:1,initSql:'INSERT INTO init VALUES (8)'});
  assert.equal(String((await query('SELECT count(*) AS n FROM init')).data[0].n),'2');
  assert.equal((await query('CREATE TABLE multi(i INTEGER); INSERT INTO multi VALUES (42); SELECT i FROM multi')).data[0].i,42);
  assert.equal((await query('SELECT version() AS v')).data[0].v,'v2.0.1');
  const result = await query(`SELECT NULL::INTEGER AS nil, '' AS empty, false AS flag,
    0::TINYINT AS tiny, -12::SMALLINT AS small, 123::INTEGER AS ordinary, 42::UINTEGER AS unsigned,
    9007199254740993::BIGINT AS big, 18446744073709551615::UBIGINT AS ubig,
    170141183460469231731687303715884105727::HUGEINT AS huge,
    123.45::DECIMAL(18,2) AS amount, 12345678901234567890.12::DECIMAL(30,2) AS precise,
    DATE '2025-01-02' AS day, TIME '03:04:05' AS tm,
    TIMESTAMP '2025-01-02 03:04:05' AS stamp, TIMESTAMPTZ '2025-01-02 03:04:05+00' AS tz,
    [1,NULL,3] AS items, {'a':42,'b':'x'} AS obj, MAP(['k'],[42]) AS mapping,
    'NaN'::DOUBLE AS nan, 'Infinity'::DOUBLE AS inf, '-Infinity'::DOUBLE AS ninf`);
  const row = result.data[0];
  assert.deepEqual([row.nil,row.empty,row.flag,row.tiny,row.small,row.ordinary,row.unsigned],[null,'',false,0,-12,123,42]);
  assert.deepEqual([row.big,row.ubig,row.huge,row.precise],['9007199254740993','18446744073709551615','170141183460469231731687303715884105727','12345678901234567890.12']);
  assert.equal(String(row.amount),'123.45');
  assert.equal(row.day,'2025-01-02');
  assert.match(row.tm,/^03:04:05/);
  assert.match(row.stamp,/^2025-01-02[ T]03:04:05/);
  assert.match(row.tz,/^2025-01-02[ T]03:04:05/);
  assert.deepEqual(row.items,[1,null,3]);
  assert.deepEqual(row.obj,{a:42,b:'x'});
  assert.deepEqual(row.mapping,[{key:'k',value:42}]);
  assert.deepEqual([row.nan,row.inf,row.ninf].map(String).map(s=>s.toLowerCase()),['nan','infinity','-infinity']);
  const types = Object.fromEntries(result.meta.map(m=>[m.name,m.type]));
  for (const [key,type] of Object.entries({nil:'INTEGER',empty:'VARCHAR',flag:'BOOLEAN',tiny:'TINYINT',small:'SMALLINT',big:'BIGINT',huge:'HUGEINT',amount:'DECIMAL',day:'DATE',tm:'TIME',stamp:'TIMESTAMP',tz:'TIMESTAMP',obj:'STRUCT',mapping:'MAP'})) assert.ok(types[key].startsWith(type),key+': '+types[key]);

  const duplicates = await query('SELECT 2 AS "2", 1 AS "1", 10 AS a, 11 AS a, 12 AS a_1');
  const columns = columnsFromMeta(duplicates.meta);
  assert.deepEqual(columns,['2','1','a','a_2','a_1']);
  assert.deepEqual(getResultColumns(duplicates.data,columns),columns);
  assert.deepEqual(columns.map(k=>duplicates.data[0][k]),[2,1,10,11,12]);
  const empty = await query('SELECT 1 AS n, NULL::VARCHAR AS text WHERE false');
  assert.deepEqual(empty.data,[]);
  assert.deepEqual(empty.meta,[{name:'n',type:'INTEGER'},{name:'text',type:'VARCHAR'}]);
  await post('query',{query:'SELECT * FROM missing_lens_table'},500);
  assert.equal((await post('query',{query:`SELECT i FROM range(${MAX_RESULT_ROWS+1}) t(i)`},500)).error,rowLimitMessage());
  await query('CREATE TABLE stats(v INTEGER); INSERT INTO stats VALUES (10),(20),(NULL)');
  const stats = parseRemoteStatsRows((await query(buildRemoteStatsQuery('stats','',false))).data,false);
  assert.equal(stats.totalRows,3);
  assert.equal(stats.parsed.v.avg,15);
  assert.equal(stats.parsed.v.sum,30);

  const x = await query("SELECT NULL::INTEGER AS nil, '' AS empty, 0 AS zero, '0' AS text_zero, false AS flag, 123.45::DECIMAL(18,2) AS amount, 9007199254740993::BIGINT AS big");
  const file = join(folder,'result.xlsx');
  globalThis.window = {__TAURI__:{dialog:{save:async()=>file},fs:{writeBinaryFile:writeFile}}};
  try {
    await exportToExcel({data:x.data,columns:columnsFromMeta(x.meta),columnTypes:Object.fromEntries(x.meta.map(m=>[m.name,m.type])),settings:{...DEFAULT_EXCEL_SETTINGS,enableTotalsRow:false}});
  } finally { delete globalThis.window; }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await readFile(file));
  const cells = wb.worksheets[0].getRow(2);
  assert.deepEqual(Array.from({length:7},(_,i)=>cells.getCell(i+1).value),[null,'',0,'0',false,123.45,'9007199254740993']);
  await post('disconnect');
  await post('query',{query:'SELECT 1'},400);
  await post('connect',{dbPath:':memory:',config:{threads:1}});
  await checkDuckMetadata(async sql=>(await query(sql)).data);
  await post('disconnect');
  console.log('Express/Neo API and schema integration passed');
} finally {
  if (server.exitCode===null && server.signalCode===null) {
    try { await fetch(base+'disconnect',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(2000)}); } catch {}
    server.kill('SIGTERM');
    const timer=setTimeout(()=>server.kill('SIGKILL'),3000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  await rm(folder,{recursive:true,force:true});
}
