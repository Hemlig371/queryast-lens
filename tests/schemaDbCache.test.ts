import './setupIndexedDB';
import { describe, it, expect, vi } from 'vitest';
import { readMcpSchema } from '../src/utils/schemaMetadata';
import { buildTableColumnsKey } from '../src/utils/schemaKeys';
import {
  saveSchemaCache,
  getSchemaCache,
  getAllSchemaCacheEntries,
  importSchemaCacheEntries,
  cleanupOldSchemaCaches,
  SchemaCacheEntry
} from '../src/utils/schemaDbCache';

describe('schemaDbCache (IndexedDB database schema cache)', () => {
  it('should save and get schema cache entry', async () => {
    const entry: SchemaCacheEntry = {
      dbKey: 'clickhouse_prod_db',
      timestamp: Date.now(),
      tables: [
        {
          database_name: 'default',
          schema_name: 'default',
          table_name: 'users',
          table_type: 'Tables',
          estimated_rows: 1000
        }
      ],
      tableColumnsMap: {
        'default.users': [
          { column_name: 'id', data_type: 'UInt64' },
          { column_name: 'email', data_type: 'String' }
        ]
      }
    };

    await saveSchemaCache(entry);

    const loaded = await getSchemaCache('clickhouse_prod_db');
    expect(loaded).not.toBeNull();
    expect(loaded?.tables.length).toBe(1);
    expect(loaded?.tables[0].table_name).toBe('users');
    expect(loaded?.tableColumnsMap['default.users'].length).toBe(2);
  });

  it('should get all schema cache entries', async () => {
    const entry1: SchemaCacheEntry = {
      dbKey: 'db_1',
      timestamp: Date.now(),
      tables: [],
      tableColumnsMap: {}
    };
    const entry2: SchemaCacheEntry = {
      dbKey: 'db_2',
      timestamp: Date.now(),
      tables: [],
      tableColumnsMap: {}
    };

    await saveSchemaCache(entry1);
    await saveSchemaCache(entry2);

    const all = await getAllSchemaCacheEntries();
    expect(all.length).toBeGreaterThanOrEqual(2);
    const keys = all.map(e => e.dbKey);
    expect(keys).toContain('db_1');
    expect(keys).toContain('db_2');
  });

  it('should import schema cache entries', async () => {
    const entries: SchemaCacheEntry[] = [
      {
        dbKey: 'imp_1',
        timestamp: Date.now(),
        tables: [{ database_name: 'd', schema_name: 's', table_name: 't1', table_type: 'Tables' }],
        tableColumnsMap: {}
      }
    ];

    await importSchemaCacheEntries(entries);
    const loaded = await getSchemaCache('imp_1');
    expect(loaded).not.toBeNull();
    expect(loaded?.tables[0].table_name).toBe('t1');
  });

  it('should cleanup stale schema cache entries older than threshold', async () => {
    const now = Date.now();
    const tenDaysAgo = now - 10 * 24 * 60 * 60 * 1000;

    const freshEntry: SchemaCacheEntry = {
      dbKey: 'fresh_db',
      timestamp: now,
      tables: [],
      tableColumnsMap: {}
    };

    const staleEntry: SchemaCacheEntry = {
      dbKey: 'stale_db',
      timestamp: tenDaysAgo,
      tables: [],
      tableColumnsMap: {}
    };

    await saveSchemaCache(freshEntry);
    await saveSchemaCache(staleEntry);

    await cleanupOldSchemaCaches(7);

    const fresh = await getSchemaCache('fresh_db');
    expect(fresh).not.toBeNull();

    const stale = await getSchemaCache('stale_db');
    expect(stale).toBeNull();
  });
});

const table = {database_name:'lens_test',schema_name:'main',table_name:'orders',table_type:'Tables' as const,estimated_rows:4};
const key = buildTableColumnsKey('duckdb','lens_test','main','orders');
const columns = [{column_name:'id',data_type:'INTEGER',keys:['PRIMARY KEY']},{column_name:'amount',data_type:'DECIMAL(12,2)',keys:[]}];
const index = {kind:'index' as const,name:'idx_amount',type:'',expression:'[amount]',definition:'CREATE INDEX idx_amount ON orders(amount);'};

it('preserves known empty and unavailable metadata through IndexedDB and MCP', async () => {
  const legacy: SchemaCacheEntry = {dbKey:'legacy_mcp',timestamp:Date.now(),tables:[table],tableColumnsMap:{[key]:[{column_name:'id',data_type:'INTEGER'}]}};
  const known: SchemaCacheEntry = {dbKey:'known_mcp',timestamp:Date.now(),tables:[table],databases:['lens_test'],schemas:[],tableColumnsMap:{[key]:columns},indexes:{[key]:[]}};
  const indexed: SchemaCacheEntry = {...known,dbKey:'indexed_mcp',indexes:{[key]:[index]}};
  await importSchemaCacheEntries([legacy,known,indexed]);
  for (const original of [legacy,known,indexed]) {
    const snapshot = await getSchemaCache(original.dbKey);
    expect(snapshot).toEqual(original);
    const loadTree = vi.fn(), loadColumns = vi.fn(), requireIdle = vi.fn();
    const access = {snapshot:()=>snapshot,epoch:()=>0,checkConnection:()=>{},treePending:()=>false,loadTree,loadColumns,requireIdle};
    const tree = await readMcpSchema('duckdb',undefined,access);
    const details = await readMcpSchema('duckdb',table,access);
    if (original===legacy) {
      expect(tree).toEqual({tables:[table]});
      expect(details).toEqual({...table,columns:legacy.tableColumnsMap[key]});
    } else {
      expect(tree).toEqual({tables:[table],databases:['lens_test'],schemas:[]});
      expect(details).toEqual({...table,columns,indexes:original.indexes![key]});
    }
    expect(loadTree).not.toHaveBeenCalled();
    expect(loadColumns).not.toHaveBeenCalled();
    expect(requireIdle).not.toHaveBeenCalled();
  }
});

it('MCP loads only missing metadata, reuses the shared snapshot, and reads published rather than returned columns', async () => {
  let snapshot: SchemaCacheEntry | null = null;
  let epoch = 0;
  const loadTree = vi.fn(async () => {
    ++epoch;
    snapshot = {dbKey:'live',timestamp:0,tables:[table],databases:['lens_test'],schemas:[],tableColumnsMap:{}};
    return [table];
  });
  const loadColumns = vi.fn(async () => {
    snapshot = {...snapshot!,tableColumnsMap:{[key]:columns},indexes:{[key]:[index]}};
    return [{column_name:'stale',data_type:'VARCHAR'}];
  });
  const access = {snapshot:()=>snapshot,epoch:()=>epoch,checkConnection:()=>{},treePending:()=>false,requireIdle:()=>{},loadTree,loadColumns};
  expect(await readMcpSchema('duckdb',undefined,access)).toEqual({tables:[table],databases:['lens_test'],schemas:[]});
  expect(loadColumns).not.toHaveBeenCalled();
  expect(await readMcpSchema('duckdb',table,access)).toEqual({...table,columns,indexes:[index]});
  expect(await readMcpSchema('duckdb',table,access)).toEqual({...table,columns,indexes:[index]});
  expect(loadTree).toHaveBeenCalledTimes(1);
  expect(loadColumns).toHaveBeenCalledTimes(1);
  expect(snapshot!.tableColumnsMap[key]).toEqual(columns);
});

it('MCP returns an uncached macro fallback only for the current call', async () => {
  const macro = {...table,table_name:'m',table_type:'Macros' as const};
  const snapshot: SchemaCacheEntry = {dbKey:'live',timestamp:0,tables:[macro],tableColumnsMap:{}};
  const fallback = [{column_name:'macro()',data_type:'macro'}];
  const loadColumns = vi.fn(async()=>fallback);
  const access = {snapshot:()=>snapshot,epoch:()=>0,checkConnection:()=>{},treePending:()=>false,requireIdle:()=>{},loadTree:vi.fn(),loadColumns};
  expect(await readMcpSchema('duckdb',macro,access)).toEqual({...macro,columns:fallback});
  expect(await readMcpSchema('duckdb',macro,access)).toEqual({...macro,columns:fallback});
  expect(loadColumns).toHaveBeenCalledTimes(2);
  expect(snapshot.tableColumnsMap).toEqual({});
});

it('MCP rejects stale metadata from a refresh or reconnection to the same database key', async () => {
  for (const phase of ['tree','columns']) {
    let epoch=0;
    const entry: SchemaCacheEntry = {dbKey:'same',timestamp:0,tables:[table],tableColumnsMap:{}};
    let snapshot: SchemaCacheEntry | null = phase==='tree' ? null : entry;
    const access = {
      snapshot:()=>snapshot,epoch:()=>epoch,checkConnection:()=>{},treePending:()=>false,requireIdle:()=>{},
      loadTree: async () => { ++epoch; await Promise.resolve(); ++epoch; snapshot=entry; return [table]; },
      loadColumns: async () => { await Promise.resolve(); ++epoch; snapshot={...entry,tableColumnsMap:{[key]:columns}}; return columns; },
    };
    await expect(readMcpSchema('duckdb',table,access)).rejects.toThrow('CONNECTION_CHANGED');
  }
});

it('MCP rejects an aborted schema operation and preserves the busy guard for uncached data', async () => {
  const snapshot: SchemaCacheEntry = {dbKey:'live',timestamp:0,tables:[table],tableColumnsMap:{}};
  let aborted=false;
  const access = {snapshot:()=>snapshot,epoch:()=>0,checkConnection:()=>{if(aborted)throw Error('MCP_STOPPED');},
    treePending:()=>false,requireIdle:()=>{},loadTree:vi.fn(),loadColumns:vi.fn(async()=>{aborted=true;return columns;})};
  await expect(readMcpSchema('duckdb',table,access)).rejects.toThrow('MCP_STOPPED');
  aborted=false;
  await expect(readMcpSchema('duckdb',table,{...access,requireIdle:()=>{throw Error('BUSY');}})).rejects.toThrow('BUSY');
  expect(access.loadColumns).toHaveBeenCalledTimes(1);
});
