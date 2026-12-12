import { expect, it, vi } from 'vitest';
import { isSystemDb, readTree, readDetails, detailSql } from '../src/utils/schemaMetadata';

it('keeps empty branches apart from the MCP object list in one query', async () => {
  const table = {database_name: 'db', schema_name: 's', table_name: 'm', table_type: 'Macros'};
  const run = vi.fn(async () => [
    {kind:'database', database_name:'empty'}, {kind:'schema', database_name:'db', schema_name:'empty'},
    {kind:'object', ...table},
  ]);
  expect(await readTree('duckdb',run)).toEqual({
    databases:['empty'], schemas:[{database_name:'db',schema_name:'empty'}], tables:[table],
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect(isSystemDb('duckdb','information_schema')).toBe(false);
  for (const db of ['system','INFORMATION_SCHEMA','information_schema']) expect(isSystemDb('clickhouse',db)).toBe(true);
});

it('loads key flags and ordered indexes with columns in one request', async () => {
  const run = vi.fn(async () => [
    {kind:'projection',column_name:'a',data_type:'Normal',expression:'a, b',definition:'SELECT a,b ORDER BY a,b'},
    {kind:'index',column_name:'z',data_type:'minmax',expression:'k',definition:null},
    {kind:'column',column_name:'k',data_type:'Int32',pk:1,sk:1,part:0,fk:0},
    {kind:'index',column_name:'b',data_type:'set(100)',expression:'',definition:undefined},
    {kind:'column',column_name:'v',data_type:'String',pk:0,sk:0,part:0,fk:0},
  ]);
  const result = await readDetails('clickhouse','db','db','t','Tables',run);
  expect(result.columns[0].keys).toEqual(['PRIMARY KEY','ORDER BY']);
  expect(result.columns[1].keys).toEqual([]);
  expect(result.indexes).toEqual([
    {kind:'index',name:'b',type:'set(100)'},
    {kind:'index',name:'z',type:'minmax',expression:'k'},
    {kind:'projection',name:'a',type:'Normal',expression:'a, b',definition:'SELECT a,b ORDER BY a,b'},
  ]);
  expect(run).toHaveBeenCalledTimes(1);
});

it('does not retry a successful empty response or stale request', async () => {
  const run = vi.fn(async () => []);
  await readTree('duckdb',run);
  expect(await readDetails('duckdb','db','s','t','Views',run)).toEqual({columns:[],indexes:[]});
  expect(run).toHaveBeenCalledTimes(2);
  const stale = vi.fn(async () => { throw Error('cancelled'); });
  await expect(readTree('duckdb',stale,()=>false)).rejects.toThrow('cancelled');
  await expect(readDetails('duckdb','db','s','t','Tables',stale,()=>false)).rejects.toThrow('cancelled');
  expect(stale).toHaveBeenCalledTimes(2);
});

it('falls back on malformed rows and catalog errors without caching a failed load', async () => {
  const run = vi.fn().mockResolvedValueOnce([{kind:'unknown'}]).mockResolvedValueOnce([])
    .mockRejectedValueOnce(Error('restricted')).mockRejectedValueOnce(Error('keys restricted'))
    .mockResolvedValueOnce([{column_name:'id',data_type:'UInt32'}]);
  expect(await readTree('clickhouse',run)).toEqual({tables:[]});
  expect(await readDetails('clickhouse','db','db','t','Tables',run)).toEqual({columns:[{column_name:'id',data_type:'UInt32'}]});
  expect(run).toHaveBeenCalledTimes(5);
  await expect(readDetails('clickhouse','db','db','t','Tables',async()=>{throw Error('offline')})).rejects.toThrow('offline');
  expect(detailSql('duckdb',"d'b",'s','t').extended).toContain("database_name = 'd''b'");
});

it('merges composite and overlapping DuckDB keys regardless of row order', async () => {
  const run = vi.fn(async () => [
    {kind:'key', column_name:'a', data_type:'FOREIGN KEY'},
    {kind:'column', column_name:'b', data_type:'INTEGER'},
    {kind:'column', column_name:'a', data_type:'INTEGER'},
    {kind:'column', column_name:'z', data_type:'VARCHAR'},
    {kind:'key', column_name:'a', data_type:'PRIMARY KEY'},
    {kind:'key', column_name:'b', data_type:'PRIMARY KEY'},
    {kind:'key', column_name:'a', data_type:'FOREIGN KEY'},
  ]);
  const {columns} = await readDetails('duckdb','db','s','t','Tables',run);
  expect(columns.map(c=>[c.column_name,c.keys])).toEqual([
    ['b',['PRIMARY KEY']], ['a',['PRIMARY KEY','FOREIGN KEY']], ['z',[]],
  ]);
  expect(run).toHaveBeenCalledTimes(1);
});

it('shows an uncached macro fallback on error and permits a later retry', async () => {
  const run = vi.fn().mockRejectedValueOnce(Error('restricted'))
    .mockResolvedValueOnce([{function_name:'m',parameters:['a','b'],return_type:'INTEGER'}]);
  expect(await readDetails('duckdb','db','s','m','Macros',run)).toEqual({
    columns:[{column_name:'macro()',data_type:'macro'}], cacheable:false,
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect(await readDetails('duckdb','db','s','m','Macros',run)).toEqual({
    columns:[{column_name:'(a, b)',data_type:'INTEGER'}],
  });
  expect(run).toHaveBeenCalledTimes(2);
});

it('does not return a macro fallback or details from a cancelled request', async () => {
  const failed = vi.fn().mockRejectedValue(Error('cancelled'));
  await expect(readDetails('duckdb','db','s','m','Macros',failed,()=>false)).rejects.toThrow('cancelled');
  const resolved = vi.fn().mockResolvedValue([{function_name:'m'}]);
  await expect(readDetails('duckdb','db','s','m','Macros',resolved,()=>false)).rejects.toThrow('STALE_SCHEMA');
  expect(failed).toHaveBeenCalledTimes(1);
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('retains ClickHouse keys if index or projection catalogs are restricted', async () => {
  const run = vi.fn().mockRejectedValueOnce(Error('no access')).mockResolvedValueOnce([
    {kind:'column',column_name:'a',data_type:'UInt32',pk:1,sk:1,part:0,fk:0},
    {kind:'column',column_name:'b',data_type:'String',pk:0,sk:0,part:0,fk:0},
  ]);
  const sql = detailSql('clickhouse','db','db','t');
  expect(await readDetails('clickhouse','db','db','t','Tables',run)).toEqual({columns:[
    {column_name:'a',data_type:'UInt32',keys:['PRIMARY KEY','ORDER BY']},
    {column_name:'b',data_type:'String',keys:[]},
  ]});
  expect(run.mock.calls).toEqual([[sql.extended],[sql.withKeys]]);
  expect(sql.withKeys).not.toMatch(/system\.(data_skipping_indices|projections)/);
});

it('does not continue a ClickHouse fallback after cancellation or return stale results', async () => {
  for (const cancelAt of [1,2,3]) {
    let calls=0, live=true;
    const run=vi.fn(async () => {
      if (++calls===cancelAt) {
        live=false;
        if (cancelAt===3) return [{column_name:'a',data_type:'UInt32'}];
      }
      throw Error('restricted');
    });
    await expect(readDetails('clickhouse','db','db','t','Tables',run,()=>live)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(cancelAt);
  }
  const run=vi.fn(async () => []);
  await expect(readDetails('clickhouse','db','db','t','Tables',run,()=>false)).rejects.toThrow('STALE_SCHEMA');
  expect(run).toHaveBeenCalledTimes(1);
});

it('does not label unavailable DuckDB keys or indexes as empty', async () => {
  const run = vi.fn().mockRejectedValueOnce(Error('restricted')).mockResolvedValueOnce([{column_name:'a',data_type:'INTEGER'}]);
  expect(await readDetails('duckdb','db','s','t','Tables',run)).toEqual({columns:[{column_name:'a',data_type:'INTEGER'}]});
  expect(run).toHaveBeenCalledTimes(2);
});
