import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tableFromIPC} from 'apache-arrow';
import {normalizeWasmTable} from '../src/utils/wasmResult.ts';
import {checkDuckMetadata} from './schemaMetadata.integration.mjs';

const folder = process.env.LENS_ARROW_FIXTURE_DIR;
if (process.argv.includes('--native')) {
  assert.ok(folder);
  const steps = JSON.parse(await readFile(join(folder,'schema-steps.json'),'utf8'));
  let index = 0;
  async function next(sql, setup) {
    const step = steps[index++];
    assert.deepEqual(step,{sql,setup});
    if (setup) return;
    return normalizeWasmTable(tableFromIPC(await readFile(join(folder,`schema-${index-1}.native.arrow`)))).rows;
  }
  await checkDuckMetadata(sql=>next(sql,false),sql=>next(sql,true));
  assert.equal(index,steps.length);
  console.log('Native DuckDB schema integration passed');
} else {
  const require = createRequire(import.meta.url);
  const d = require('@duckdb/duckdb-wasm/blocking');
  const db = await d.createDuckDB({base:{mainModule:require.resolve('@duckdb/duckdb-wasm/dist/duckdb-base.wasm'),mainWorker:''}},new d.ConsoleLogger(d.LogLevel.ERROR),d.NODE_RUNTIME);
  await db.instantiate(()=>{});
  const conn = db.connect();
  const steps = [];
  try {
    await checkDuckMetadata(sql=>{
      steps.push({sql,setup:false});
      return normalizeWasmTable(conn.query(sql)).rows;
    },sql=>{
      steps.push({sql,setup:true});
      conn.query(sql);
    });
    if (folder) {
      await mkdir(folder,{recursive:true});
      await writeFile(join(folder,'schema-steps.json'),JSON.stringify(steps));
    }
    console.log('WASM DuckDB schema integration passed');
  } finally { conn.close(); db.reset(); }
}
