import assert from 'node:assert/strict';
import {getClickhouseUrl,getClickhouseHeaders,parseClickhouseResponse} from '../src/lib/clickhouse.ts';
import {checkClickHouseMetadata} from './schemaMetadata.integration.mjs';
const config = {protocol:'http',host:process.env.LENS_CLICKHOUSE_HOST || '127.0.0.1:8123',database:'default',user:'lens',key:'lens_test'};
async function run(sql) {
  const res = await fetch(getClickhouseUrl(config),{method:'POST',headers:getClickhouseHeaders(config),body:sql,signal:AbortSignal.timeout(30000)});
  const text = await res.text();
  assert.ok(res.ok,sql+': '+text);
  return parseClickhouseResponse(text,sql).data ?? [];
}
assert.equal((await run('SELECT version() AS v FORMAT JSON'))[0].v,'25.8.12.129');
await checkClickHouseMetadata(run);
console.log('ClickHouse schema integration passed');
