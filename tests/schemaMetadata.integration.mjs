// Shared assertions for real WASM, Express/Neo, Native and ClickHouse.
import assert from 'node:assert/strict';
import { readTree, readDetails, treeSql, detailSql, isSystemDb } from '../src/utils/schemaMetadata.ts';

export const duckSetup = [
  "ATTACH ':memory:' AS empty_db",
  'CREATE SCHEMA empty_schema',
  'CREATE TABLE parent (a INTEGER, b INTEGER, PRIMARY KEY(a,b))',
  'CREATE TABLE "child\'s" (z VARCHAR, a INTEGER, b INTEGER, PRIMARY KEY(a,b), FOREIGN KEY(a,b) REFERENCES parent(a,b))',
  'CREATE INDEX ix_z ON "child\'s"(z)',
  'CREATE UNIQUE INDEX ix_ab ON "child\'s"(a,b)',
  'CREATE VIEW child_view AS SELECT z,a,b FROM "child\'s"',
  'CREATE MACRO lens_test_macro(x) AS x + 1',
];

async function once(run, action, sql) {
  const calls = [];
  const result = await action(async q => { calls.push(q); return run(q); });
  assert.equal(calls.length, 1, 'extended metadata query must succeed without fallback: ' + calls.join('\n'));
  if (sql) assert.equal(calls[0], sql);
  return result;
}

export async function checkDuckMetadata(run, setup = run) {
  assert.equal((await run('SELECT version() AS v'))[0].v, 'v2.0.1');
  const empty = await once(run, r => readTree('duckdb',r), treeSql('duckdb'));
  assert.ok(empty.databases?.includes('memory'));
  assert.ok(empty.schemas?.some(s => s.database_name === 'memory' && s.schema_name === 'main'));
  assert.ok(!empty.tables.some(t => t.database_name === 'memory' && t.table_type === 'Tables'));
  for (const sql of duckSetup) await setup(sql);
  const tree = await once(run, r => readTree('duckdb',r), treeSql('duckdb'));
  assert.ok(tree.databases.includes('empty_db'));
  assert.ok(tree.schemas.some(s => s.database_name === 'memory' && s.schema_name === 'empty_schema'));
  assert.ok(tree.tables.some(t => isSystemDb('duckdb',t.database_name)));
  for (const [table,type] of [['parent','Tables'],["child's",'Tables'],['child_view','Views'],['lens_test_macro','Macros']]) {
    assert.ok(tree.tables.some(t => t.database_name === 'memory' && t.schema_name === 'main' && t.table_name === table && t.table_type === type), table);
  }
  const details = await once(run, r => readDetails('duckdb','memory','main',"child's",'Tables',r), detailSql('duckdb','memory','main',"child's").extended);
  assert.deepEqual(details.columns, [
    {column_name:'z',data_type:'VARCHAR',keys:[]},
    {column_name:'a',data_type:'INTEGER',keys:['PRIMARY KEY','FOREIGN KEY']},
    {column_name:'b',data_type:'INTEGER',keys:['PRIMARY KEY','FOREIGN KEY']},
  ]);
  assert.deepEqual(details.indexes.map(i=>[i.kind,i.name,i.type]), [['index','ix_ab','UNIQUE'],['index','ix_z','']]);
  assert.match(details.indexes[0].expression,/a.*b/);
  assert.match(details.indexes[1].expression,/z/);
  for (const index of details.indexes) assert.match(index.definition,/CREATE .*INDEX/i);
  const view = await once(run, r => readDetails('duckdb','memory','main','child_view','Views',r), detailSql('duckdb','memory','main','child_view').extended);
  assert.deepEqual(view.columns.map(c => c.column_name), ['z','a','b']);
  const macro = await once(run, r => readDetails('duckdb','memory','main','lens_test_macro','Macros',r));
  assert.notEqual(macro.cacheable,false);
  assert.match(macro.columns[0].column_name,/x/);
  assert.equal(typeof macro.columns[0].data_type,'string');
}

export async function checkClickHouseMetadata(run) {
  const db = 'lens_metadata';
  const table = "child's";
  await run('CREATE DATABASE lens_metadata');
  try {
    const tree = await once(run,r => readTree('clickhouse',r),treeSql('clickhouse'));
    assert.ok(tree.databases.includes(db));
    assert.ok(tree.databases.includes('system'));
    assert.ok(!tree.tables.some(t => t.database_name === db));
    await run(`CREATE TABLE lens_metadata.\`child's\` (
      z String, a UInt32, b UInt32, c UInt32,
      INDEX z_idx z TYPE bloom_filter GRANULARITY 1,
      INDEX a_idx c TYPE minmax GRANULARITY 1,
      PROJECTION z_proj (SELECT z,a ORDER BY z),
      PROJECTION a_proj (SELECT a,b ORDER BY b)
      ) ENGINE=MergeTree PARTITION BY b PRIMARY KEY a ORDER BY (a,c)`);
    await run("CREATE VIEW lens_metadata.child_view AS SELECT z,a FROM lens_metadata.`child's`");
    const populated = await once(run,r => readTree('clickhouse',r),treeSql('clickhouse'));
    assert.ok(populated.tables.some(t => t.database_name === db && t.table_name === table && t.table_type === 'Tables'));
    assert.ok(populated.tables.some(t => t.database_name === db && t.table_name === 'child_view' && t.table_type === 'Views'));
    assert.ok(populated.tables.some(t => isSystemDb('clickhouse',t.database_name)));
    const details = await once(run,r => readDetails('clickhouse',db,db,table,'Tables',r),detailSql('clickhouse',db,db,table).extended);
    assert.deepEqual(details.columns, [
      {column_name:'z',data_type:'String',keys:[]},
      {column_name:'a',data_type:'UInt32',keys:['PRIMARY KEY','ORDER BY']},
      {column_name:'b',data_type:'UInt32',keys:['PARTITION BY']},
      {column_name:'c',data_type:'UInt32',keys:['ORDER BY']},
    ]);
    assert.deepEqual(details.indexes.map(i => [i.kind,i.name]), [
      ['index','a_idx'],['index','z_idx'],['projection','a_proj'],['projection','z_proj'],
    ]);
    assert.ok(details.indexes.every(i => typeof i.type === 'string' && i.type.length));
    assert.equal(details.indexes[0].expression,'c');
    assert.equal(details.indexes[1].expression,'z');
    assert.match(details.indexes[0].type,/minmax/i);
    assert.match(details.indexes[1].type,/bloom_filter/i);
    assert.match(details.indexes[2].expression,/b/);
    assert.match(details.indexes[3].expression,/z/);
    for (const projection of details.indexes.slice(2)) assert.match(projection.definition,/SELECT/i);
    const sql = detailSql('clickhouse',db,db,table);
    const calls = [];
    const restricted = await readDetails('clickhouse',db,db,table,'Tables',async q => {
      calls.push(q);
      if (q===sql.extended) throw Error('restricted catalogs');
      return run(q);
    });
    assert.deepEqual(restricted,{columns:details.columns});
    assert.deepEqual(calls,[sql.extended,sql.withKeys]);
    const basicCalls = [];
    const basic = await readDetails('clickhouse',db,db,table,'Tables',async q => {
      basicCalls.push(q);
      if (q!==sql.fallback) throw Error('restricted metadata');
      return run(q);
    });
    assert.deepEqual(basic,{columns:details.columns.map(({column_name,data_type})=>({column_name,data_type}))});
    assert.deepEqual(basicCalls,[sql.extended,sql.withKeys,sql.fallback]);
    const view = await once(run,r => readDetails('clickhouse',db,db,'child_view','Views',r),detailSql('clickhouse',db,db,'child_view').extended);
    assert.deepEqual(view.columns.map(c => c.column_name), ['z','a']);
  } finally { await run('DROP DATABASE lens_metadata'); }
}
