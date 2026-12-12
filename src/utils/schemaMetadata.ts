import { buildTableColumnsKey, type SchemaEngine } from './schemaKeys';
import type { SchemaCacheEntry, SchemaColumnItem, SchemaIndex, SchemaTableItem } from './schemaDbCache';

type Run = (sql: string) => Promise<any[]>;
export const isSystemDb = (engine: SchemaEngine, db: string) =>
  db.toLowerCase() === 'system' || (engine === 'clickhouse' && db.toLowerCase() === 'information_schema');

const duckTables = `SELECT database_name, schema_name, table_name, 'Tables' AS table_type, estimated_size AS estimated_rows FROM duckdb_tables()
  UNION ALL SELECT database_name, schema_name, view_name, 'Views', NULL FROM duckdb_views()`;
const macros = `SELECT DISTINCT database_name, schema_name, function_name AS table_name, 'Macros' AS table_type,
  NULL AS estimated_rows FROM duckdb_functions() WHERE function_type LIKE '%macro%'`;
const chTables = `SELECT database AS database_name, database AS schema_name, name AS table_name,
  CASE WHEN engine LIKE '%MaterializedView%' THEN 'Material Views' WHEN engine LIKE '%View%' THEN 'Views'
  WHEN engine LIKE '%Dictionary%' THEN 'Dictionaries' ELSE 'Tables' END AS table_type, total_bytes AS table_bytes FROM system.tables`;
const order = ' ORDER BY database_name, schema_name, table_type, table_name';

export function treeSql(engine: SchemaEngine) {
  if (engine === 'clickhouse') return `SELECT * FROM (SELECT 'object' AS kind, * FROM (${chTables})
    UNION ALL SELECT 'database', name, '', '', '', NULL FROM system.databases)${order} FORMAT JSON`;
  return `SELECT 'object' AS kind, * FROM (${duckTables} UNION ALL ${macros})
    UNION ALL SELECT 'database', database_name, '', '', '', NULL FROM duckdb_databases() WHERE NOT internal
    UNION ALL SELECT 'schema', s.database_name, s.schema_name, '', '', NULL
    FROM duckdb_schemas() s JOIN duckdb_databases() d USING(database_name)
    WHERE NOT d.internal AND (NOT s.internal OR s.schema_name = 'main')${order}`;
}

function check(valid: unknown) {
  if (!valid) throw new Error('Invalid schema response');
}
const objectRow = (r: any) => [r?.database_name, r?.schema_name, r?.table_name, r?.table_type].every(v => typeof v === 'string' && v.length > 0);

export async function readTree(engine: SchemaEngine, run: Run, live = () => true) {
  const databases: string[] = [];
  const schemas: {database_name: string; schema_name: string}[] = [];
  const tables: SchemaTableItem[] = [];
  try {
    const rows = await run(treeSql(engine));
    check(live());
    for (const {kind, ...row} of rows) {
      check(typeof row.database_name === 'string' && row.database_name);
      if (kind === 'database') databases.push(row.database_name);
      else if (kind === 'schema' && row.schema_name) schemas.push({database_name: row.database_name, schema_name: row.schema_name});
      else {
        check(kind === 'object' && objectRow(row));
        tables.push(row as SchemaTableItem);
      }
    }
    return {tables, databases, ...(engine === 'duckdb' ? {schemas} : {})};
  } catch (error) {
    if (!live()) throw error;
    // Older engines and restricted catalogs can still supply the original object list.
    const objects = async (sql: string) => {
      const rows = await run(sql);
      check(live());
      check(rows.every(objectRow));
      return rows;
    };
    if (engine === 'clickhouse') return {tables: await objects(chTables + order + ' FORMAT JSON')};
    let rows: any[];
    try {
      rows = await objects(duckTables + order);
    } catch (error) {
      if (!live()) throw error;
      try {
        rows = await objects(`SELECT table_catalog AS database_name, table_schema AS schema_name, table_name,
          CASE WHEN table_type = 'VIEW' THEN 'Views' ELSE 'Tables' END AS table_type FROM information_schema.tables` + order);
      } catch (error) {
        if (!live()) throw error;
        rows = (await run('SHOW ALL TABLES')).map(r => ({
          database_name: r.database || r.database_name || 'memory', schema_name: r.schema || r.schema_name || 'main',
          table_name: r.name || r.table_name, table_type: r.temporary ? 'Temporary' : 'Tables'
        }));
        check(live());
        check(rows.every(objectRow));
      }
    }
    try { rows = rows.concat(await objects(macros + order)); }
    catch (error) { if (!live()) throw error; /* Optional on older catalogs. */ }
    return {tables: rows};
  }
}

function literal(s: string, ch: boolean) {
  return "'" + (ch ? s.replace(/\\/g, '\\\\') : s).replace(/'/g, "''") + "'";
}

export function detailSql(engine: SchemaEngine, db: string, schema: string, table: string) {
  const ch = engine === 'clickhouse';
  const [d,s,t] = [db,schema,table].map(v => literal(v,ch));
  const where = ch ? `database = ${d} AND table = ${t}` : `database_name = ${d} AND schema_name = ${s} AND table_name = ${t}`;
  const chColumns = `SELECT 'column' AS kind, name AS column_name, type AS data_type, position AS ordinal,
      is_in_primary_key AS pk, is_in_sorting_key AS sk, is_in_partition_key AS part, 0 AS fk,
      CAST(NULL AS Nullable(String)) AS expression, CAST(NULL AS Nullable(String)) AS definition
    FROM system.columns WHERE ${where}`;
  const withKeys = ch ? chColumns + ' ORDER BY ordinal, column_name FORMAT JSON' : undefined;
  const extended = ch ? `SELECT * FROM (${chColumns}
    UNION ALL SELECT 'index', name, type_full, 0, 0, 0, 0, 0, expr, NULL FROM system.data_skipping_indices WHERE ${where}
    UNION ALL SELECT 'projection', name, toString(type), 0, 0, 0, 0, 0, arrayStringConcat(sorting_key, ', '), query FROM system.projections WHERE ${where})
    ORDER BY kind, ordinal, column_name FORMAT JSON` :
    `SELECT 'column' AS kind, column_name, data_type, column_index AS ordinal, NULL::VARCHAR AS expression, NULL::VARCHAR AS definition
    FROM duckdb_columns() WHERE ${where}
    UNION ALL SELECT 'key', unnest(constraint_column_names), constraint_type, 0, NULL::VARCHAR, NULL::VARCHAR
    FROM duckdb_constraints() WHERE ${where} AND constraint_type IN ('PRIMARY KEY','FOREIGN KEY')
    UNION ALL SELECT 'index', index_name, CASE WHEN is_unique THEN 'UNIQUE' ELSE '' END, 0, expressions, sql
    FROM duckdb_indexes() WHERE ${where} ORDER BY kind, ordinal, column_name`;
  const fallback = ch ? `SELECT name AS column_name, type AS data_type FROM system.columns WHERE ${where} ORDER BY position FORMAT JSON`
    : `SELECT column_name, data_type FROM duckdb_columns() WHERE ${where} ORDER BY column_index`;
  return {extended, withKeys, fallback, d, s, t};
}

function clickHouseColumn(r: any): SchemaColumnItem {
  check(r.kind === 'column' && typeof r.column_name === 'string' && r.column_name && typeof r.data_type === 'string');
  check(['pk','fk','sk','part'].every(k => r[k] != null && [0,1].includes(Number(r[k]))));
  const keys = ['PRIMARY KEY','FOREIGN KEY','ORDER BY','PARTITION BY'].filter((_,i) =>
    Number([r.pk,r.fk,r.sk,r.part][i]) === 1);
  return {column_name: r.column_name, data_type: r.data_type, keys};
}

function indexText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export async function readDetails(engine: SchemaEngine, db: string, schema: string, table: string, type: string, run: Run, live = () => true):
  Promise<{columns: SchemaColumnItem[]; indexes?: SchemaIndex[]; cacheable?: false}> {
  const {extended, withKeys, fallback, d, s, t} = detailSql(engine,db,schema,table);
  const query = async (sql: string) => {
    const rows = await run(sql);
    if (!live()) throw new Error('STALE_SCHEMA');
    return rows;
  };
  if (type === 'Macros') {
    try {
      const [m] = await query(`SELECT function_name, parameters, return_type, description FROM duckdb_functions()
        WHERE function_name = ${t} AND schema_name = ${s} AND database_name = ${d}`);
      check(!m || m.function_name);
      const params = Array.isArray(m?.parameters) ? m.parameters.join(', ') : m?.parameters || '';
      const columns: SchemaColumnItem[] = [{column_name: m ? `(${params})` : 'macro()', data_type: m?.return_type || 'macro'}];
      if (m?.description) columns.push({column_name: m.description, data_type: 'info'});
      return {columns};
    } catch (error) {
      if (!live()) throw error;
      return {columns: [{column_name: 'macro()', data_type: 'macro'}], cacheable: false};
    }
  }
  try {
    const indexes: SchemaIndex[] = [];
    const columns: SchemaColumnItem[] = [];
    const keyTypes = new Map<string, Set<string>>();
    for (const r of await query(extended)) {
      check(typeof r.column_name === 'string' && r.column_name && typeof r.data_type === 'string');
      if (r.kind === 'index' || r.kind === 'projection') {
        const expression = indexText(r.expression);
        const definition = indexText(r.definition);
        indexes.push({kind: r.kind, name: r.column_name, type: r.data_type,
          ...(expression !== undefined ? {expression} : {}), ...(definition !== undefined ? {definition} : {})});
      } else if (engine === 'duckdb' && r.kind === 'key') {
        check(r.data_type === 'PRIMARY KEY' || r.data_type === 'FOREIGN KEY');
        const types = keyTypes.get(r.column_name) ?? new Set<string>();
        types.add(r.data_type);
        keyTypes.set(r.column_name, types);
      } else if (engine === 'duckdb') {
        check(r.kind === 'column');
        columns.push({column_name: r.column_name, data_type: r.data_type, keys: []});
      } else {
        columns.push(clickHouseColumn(r));
      }
    }
    if (engine === 'duckdb') {
      for (const column of columns) {
        const types = keyTypes.get(column.column_name);
        column.keys = ['PRIMARY KEY', 'FOREIGN KEY'].filter(key => types?.has(key));
      }
    }
    indexes.sort((a,b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return {columns, indexes};
  } catch (error) {
    if (!live()) throw error;
    if (withKeys) {
      try { return {columns: (await query(withKeys)).map(clickHouseColumn)}; }
      catch (error) { if (!live()) throw error; }
    }
    const basic = async (sql: string) => {
      const rows = await query(sql);
      check(rows.every(r => r?.column_name && r.data_type));
      return rows;
    };
    let rows;
    try { rows = await basic(fallback); }
    catch (error) {
      if (!live() || engine === 'clickhouse') throw error;
      try {
        rows = await basic(`SELECT column_name, data_type FROM information_schema.columns
          WHERE table_catalog = ${d} AND table_schema = ${s} AND table_name = ${t} ORDER BY ordinal_position`);
      } catch (error) {
        if (!live()) throw error;
        const name = [db,schema,table].map(v => '"' + v.replace(/"/g,'""') + '"').join('.');
        rows = (await query('DESCRIBE ' + name)).map(r => ({
          column_name: r.column_name || r.Field || r.name, data_type: r.column_type || r.Type || r.type
        }));
        check(rows.every(r => r.column_name && r.data_type));
      }
    }
    return {columns: rows.map(({column_name,data_type}) => ({column_name,data_type}))};
  }
}

// MCP uses the same snapshot and loaders as the tree; no additional cache or SQL.
type TableIdentity = Pick<SchemaTableItem, 'database_name' | 'schema_name' | 'table_name'>;
interface McpSchemaAccess {
  snapshot: () => SchemaCacheEntry | null;
  epoch: () => number;
  checkConnection: () => void;
  treePending: () => boolean;
  requireIdle: () => void;
  loadTree: () => Promise<unknown>;
  loadColumns: (table: SchemaTableItem) => Promise<SchemaColumnItem[] | undefined>;
}

export async function readMcpSchema(engine: SchemaEngine, table: TableIdentity | null | undefined, access: McpSchemaAccess) {
  let epoch = access.epoch();
  const ensureCurrent = () => {
    access.checkConnection();
    if (epoch !== access.epoch()) throw new Error('CONNECTION_CHANGED');
  };
  ensureCurrent();
  let snapshot = access.snapshot();
  if (!snapshot || access.treePending()) {
    access.requireIdle();
    const request = access.loadTree();
    // The existing tree loader advances the epoch synchronously before its first await.
    epoch = access.epoch();
    const loaded = await request;
    ensureCurrent();
    snapshot = access.snapshot();
    if (!loaded || !snapshot || access.treePending()) throw new Error('SCHEMA_UNAVAILABLE');
  }
  if (!table) {
    const {databases, schemas, tables} = snapshot;
    return {tables, ...(databases !== undefined ? {databases} : {}), ...(schemas !== undefined ? {schemas} : {})};
  }
  const findTable = (entry: SchemaCacheEntry) => entry.tables.find(row =>
    row.database_name === table.database_name && row.schema_name === table.schema_name && row.table_name === table.table_name);
  let found = findTable(snapshot);
  if (!found) throw new Error('TABLE_NOT_FOUND');
  const key = buildTableColumnsKey(engine, table.database_name, table.schema_name, table.table_name);
  let columns: SchemaColumnItem[] | undefined = snapshot.tableColumnsMap[key];
  if (columns === undefined) {
    access.requireIdle();
    const loaded = await access.loadColumns(found);
    ensureCurrent();
    snapshot = access.snapshot();
    if (!snapshot || access.treePending()) throw new Error('SCHEMA_UNAVAILABLE');
    found = findTable(snapshot);
    if (!found) throw new Error('TABLE_NOT_FOUND');
    columns = snapshot.tableColumnsMap[key] ?? (found.table_type === 'Macros' ? loaded : undefined);
    if (columns === undefined) throw new Error('COLUMNS_UNAVAILABLE');
  }
  const indexes = snapshot.indexes?.[key];
  return {...found, columns, ...(indexes !== undefined ? {indexes} : {})};
}
