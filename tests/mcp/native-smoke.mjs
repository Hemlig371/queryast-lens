import assert from 'node:assert/strict';

// Run against an open native Lens test profile with MCP enabled and a disposable database.
const token = process.env.LENS_MCP_TOKEN;
assert.match(token ?? '', /^[0-9a-f]{64}$/i, 'Set LENS_MCP_TOKEN from the test profile Vault');
const endpoint = 'http://127.0.0.1:48292/mcp';
let requestId = 0;
// Opt-in strict check: compares the complete captured result with the live Lens state.
// This is intentionally a diagnostic against the actual App, not a mock of its update logic.
const strictParity = process.argv.includes('--strict-parity');
const parityErrors = [];

async function checkParity(label, captured) {
  if (!strictParity) return;
  let current;
  // React commits its state asynchronously. Allow a short, bounded settling period.
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      current = await invoke('get_query_result');
      assert.deepEqual(current.payload, captured.payload);
      return;
    } catch (error) {
      if (error.code !== 'ERR_ASSERTION' && error.message !== 'BUSY') throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try {
    assert.ok(current, 'active result never became available');
    assert.deepEqual(current.payload, captured.payload);
  } catch (error) {
    parityErrors.push(new Error(label + ': ' + error.message));
  }
}

async function rpc(method, params) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method, params }),
  });
  assert.equal(response.status, 200);
  const body = await response.text();
  const data = body.split('\n').find(line => line.startsWith('data: '))?.slice(6) ?? body;
  const message = JSON.parse(data);
  assert.equal(message.id, requestId);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}

async function invoke(name, args = {}) {
  const result = await rpc('tools/call', { name, arguments: args });
  if (result.isError) throw new Error(result.content[0].text);
  return result.structuredContent;
}

async function execute(sql, from = 0) {
  await invoke('edit_tab', { operation: 'replace_all', text: sql });
  assert.equal((await invoke('get_active_tab')).sql, sql);
  return invoke('execute_selection', { range: { from, to: sql.length }, sql: sql.slice(from) });
}

async function result(run) {
  const wait = await invoke('wait_for_query', { query_id: run.query_id });
  const reply = await invoke('get_query_result', { query_id: run.query_id });
  assert.equal(wait.status, reply.status);
  return reply;
}

const initialized = await rpc('initialize', {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'lens-native-smoke', version: '1' },
});
assert.ok(initialized.capabilities.tools);
assert.equal((await rpc('tools/list', {})).tools.length, 7);

if (process.argv.includes('--clickhouse')) {
  const reply = await result(await execute('SELECT version() AS engine_version, toUInt64(42) AS check_value'));
  assert.equal(reply.status, 'completed', JSON.stringify(reply));
  assert.equal(Number(reply.payload.duckDbResults[0].check_value), 42);
  assert.match(reply.payload.duckDbResults[0].engine_version, /^\d+\.\d+\./);
  await checkParity('ClickHouse success', reply);
  if (strictParity) {
    const failed = await result(await execute('SELECT mcp_missing_column_for_regression'));
    assert.equal(failed.status, 'failed');
    await checkParity('ClickHouse error', failed);
  }
  const schema = await invoke('get_schema');
  assert.ok(Array.isArray(schema.tables));
  assert.ok(!('payload' in schema));
  const table = schema.tables.find(row=>row.database_name==='system' && row.table_name==='columns');
  if (table) {
    const {database_name,schema_name,table_name}=table;
    const details=await invoke('get_schema',{table:{database_name,schema_name,table_name}});
    assert.equal(details.table_name,table_name);
    assert.ok(details.columns.some(column=>column.column_name==='name'));
    assert.deepEqual(await invoke('get_schema',{table:{database_name,schema_name,table_name}}),details);
  }
  console.log('Native ClickHouse result and schema confirmed.');
} else {
  assert.equal((await result(await execute('CREATE OR REPLACE TEMP TABLE mcp_smoke AS SELECT 1 AS id;'))).status, 'completed');
  let schema;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      schema = await invoke('get_schema');
      break;
    } catch (error) {
      if (error.message !== 'BUSY') throw error;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  assert.ok(schema, 'schema refresh did not complete');
  assert.ok(Array.isArray(schema.tables));
  assert.ok(!('payload' in schema));
  const table = schema.tables.find(row => row.table_name === 'mcp_smoke');
  assert.ok(table);
  const { database_name, schema_name, table_name } = table;
  const columns = await invoke('get_schema', { table: { database_name, schema_name, table_name } });
  assert.equal(columns.table_name, table_name);
  assert.equal(columns.columns[0].column_name, 'id');
  assert.deepEqual(columns.columns[0].keys, []);
  assert.deepEqual(columns.indexes, []);
  assert.deepEqual(await invoke('get_schema', { table: { database_name, schema_name, table_name } }), columns);

  await invoke('edit_tab', { operation: 'replace_all', text: 'SELECT 0;' });
  await assert.rejects(invoke('execute_selection', { range: { from: 0, to: 9 } }));
  await assert.rejects(invoke('execute_selection', { sql: 'SELECT 0;' }), /EMPTY_SELECTION/);
  await assert.rejects(invoke('execute_selection', { range: { from: 0, to: 10 }, sql: 'SELECT 0;' }), /INVALID_RANGE/);
  await assert.rejects(invoke('execute_selection', { range: { from: 0, to: 9 }, sql: 'SELECT 1;' }), /SQL_MISMATCH/);

  const sql = "SELECT nonexistent_before_selection;\nSELECT 9223372036854775807::BIGINT AS a, 3.14::DECIMAL(9,2) AS a, DATE '2024-01-02' AS day, NULL AS missing;";
  const first = await execute(sql, sql.indexOf('\n') + 1);
  const typed = await result(first);
  assert.equal(typed.status, 'completed');
  assert.equal(typed.payload.resultColumns.length, 4);
  assert.notEqual(typed.payload.resultColumns[0], typed.payload.resultColumns[1]);
  assert.equal(typed.payload.duckDbResults[0].missing, null);
  const current = await invoke('get_query_result');
  assert.deepEqual(current.payload.duckDbResults, typed.payload.duckDbResults);
  await checkParity('DuckDB typed success', typed);

  const failed = await result(await execute('SELECT missing_col FROM mcp_smoke;'));
  assert.equal(failed.status, 'failed');
  assert.match(failed.payload.duckDbError, /missing_col/);
  await checkParity('DuckDB error following typed result', failed);
  assert.deepEqual((await invoke('get_query_result', { query_id: first.query_id })).payload, typed.payload);

  const running = await execute('SELECT SUM(sin(i)) FROM range(1000000000) t(i);');
  assert.equal(running.status, 'running');
  assert.equal((await invoke('wait_for_query', { query_id: running.query_id, timeout_ms: 1 })).status, 'running');
  await assert.rejects(invoke('execute_selection', { sql: 'SELECT 1;' }), /BUSY/);
  const cancelled = await invoke('cancel_query', { query_id: running.query_id });
  assert.match(cancelled.status, /^(cancelling|cancelled)$/);
  const stopped = await result(running);
  assert.equal(stopped.status, 'cancelled');
  await checkParity('DuckDB cancellation', stopped);

  const final = await result(await execute('SELECT 42 AS final_result;'));
  assert.equal(final.status, 'completed');
  assert.equal(final.payload.duckDbResults[0].final_result, 42);
  await checkParity('DuckDB next successful query', final);
  console.log('Native DuckDB selection, schema, results, errors and cancellation confirmed.');
}

if (parityErrors.length) throw new AggregateError(parityErrors, 'MCP and Lens result payloads differ');
if (strictParity) console.log('Complete native Lens/MCP payload parity confirmed.');
