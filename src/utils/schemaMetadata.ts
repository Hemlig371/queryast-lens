import type { SchemaEngine } from './schemaKeys';
import type { SchemaColumnItem, SchemaIndex, SchemaTableItem } from './schemaDbCache';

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
    for (const {kind, ...row} of await run(treeSql(engine))) {
      check(typeof row.database_name === 'string' && row.database_name);
      if (kind === 'database') databases.push(row.database_name);
      else if (kind === 'schema' && row.schema_name) schemas.push({database_name: row.database_name, schema_name: row.schema_name});
      else {
        check(kind === 'object' && objectRow(row));
        tables.push(row as SchemaTableItem);
      }
    }
    return {tables, databases, schemas};
  } catch (error) {
    if (!live()) throw error;
    // Older engines and restricted catalogs can still supply the original object list.
    const objects = async (sql: string) => {
      const rows = await run(sql);
      check(rows.every(objectRow));
      return rows;
    };
    if (engine === 'clickhouse') return {tables: await objects(chTables + order + ' FORMAT JSON')};
    let rows: any[];
    try {
      rows = await objects(duckTables + order);
    } catch {
      try {
        rows = await objects(`SELECT table_catalog AS database_name, table_schema AS schema_name, table_name,
          CASE WHEN table_type = 'VIEW' THEN 'Views' ELSE 'Tables' END AS table_type FROM information_schema.tables` + order);
      } catch {
        rows = (await run('SHOW ALL TABLES')).map(r => ({
          database_name: r.database || r.database_name || 'memory', schema_name: r.schema || r.schema_name || 'main',
          table_name: r.name || r.table_name, table_type: r.temporary ? 'Temporary' : 'Tables'
        }));
        check(rows.every(objectRow));
      }
    }
    try { rows = rows.concat(await objects(macros + order)); } catch { /* Optional on older catalogs. */ }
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
  const extended = ch ? `SELECT * FROM (SELECT 'column' AS kind, name AS column_name, type AS data_type, position AS ordinal,
      is_in_primary_key AS pk, is_in_sorting_key AS sk, is_in_partition_key AS part, 0 AS fk
    FROM system.columns WHERE ${where}
    UNION ALL SELECT 'index', name, type, 0, 0, 0, 0, 0 FROM system.data_skipping_indices WHERE ${where}
    UNION ALL SELECT 'projection', name, toString(type), 0, 0, 0, 0, 0 FROM system.projections WHERE ${where})
    ORDER BY kind, ordinal, column_name FORMAT JSON` :
    `SELECT 'column' AS kind, column_name, data_type, column_index AS ordinal
    FROM duckdb_columns() WHERE ${where}
    UNION ALL SELECT 'key', unnest(constraint_column_names), constraint_type, 0
    FROM duckdb_constraints() WHERE ${where} AND constraint_type IN ('PRIMARY KEY','FOREIGN KEY')
    UNION ALL SELECT 'index', index_name, CASE WHEN is_unique THEN 'UNIQUE' ELSE '' END, 0
    FROM duckdb_indexes() WHERE ${where} ORDER BY kind, ordinal, column_name`;
  const fallback = ch ? `SELECT name AS column_name, type AS data_type FROM system.columns WHERE ${where} ORDER BY position FORMAT JSON`
    : `SELECT column_name, data_type FROM duckdb_columns() WHERE ${where} ORDER BY column_index`;
  return {extended, fallback, d, s, t};
}

export async function readDetails(engine: SchemaEngine, db: string, schema: string, table: string, type: string, run: Run, live = () => true) {
  const {extended, fallback, d, s, t} = detailSql(engine,db,schema,table);
  const indexes: SchemaIndex[] = [];
  const columns: SchemaColumnItem[] = [];
  if (type === 'Macros') {
    try {
      const [m] = await run(`SELECT function_name, parameters, return_type, description FROM duckdb_functions()
        WHERE function_name = ${t} AND schema_name = ${s} AND database_name = ${d}`);
      if (!live()) throw new Error('STALE_SCHEMA');
      check(!m || m.function_name);
      const params = Array.isArray(m?.parameters) ? m.parameters.join(', ') : m?.parameters || '';
      columns.push({column_name: m ? `(${params})` : 'macro()', data_type: m?.return_type || 'macro'});
      if (m?.description) columns.push({column_name: m.description, data_type: 'info'});
      return {columns, indexes};
    } catch (error) {
      if (!live()) throw error;
      return {columns: [{column_name: 'macro()', data_type: 'macro'}], indexes, cacheable: false};
    }
  }
  try {
    const keyTypes = new Map<string, Set<string>>();
    for (const r of await run(extended)) {
      check(typeof r.column_name === 'string' && r.column_name && typeof r.data_type === 'string');
      if (r.kind === 'index' || r.kind === 'projection') {
        indexes.push({kind: r.kind, name: r.column_name, type: r.data_type});
      } else if (engine === 'duckdb' && r.kind === 'key') {
        check(r.data_type === 'PRIMARY KEY' || r.data_type === 'FOREIGN KEY');
        const types = keyTypes.get(r.column_name) ?? new Set<string>();
        types.add(r.data_type);
        keyTypes.set(r.column_name, types);
      } else if (engine === 'duckdb') {
        check(r.kind === 'column');
        columns.push({column_name: r.column_name, data_type: r.data_type});
      } else {
        check(r.kind === 'column' && ['pk','fk','sk','part'].every(k => k in r));
        const keys = ['PRIMARY KEY','FOREIGN KEY','ORDER BY','PARTITION BY'].filter((_,i) =>
          Number([r.pk,r.fk,r.sk,r.part][i]) === 1);
        columns.push({column_name: r.column_name, data_type: r.data_type, ...(keys.length ? {keys} : {})});
      }
    }
    if (keyTypes.size) {
      for (const column of columns) {
        const types = keyTypes.get(column.column_name);
        if (types) column.keys = ['PRIMARY KEY', 'FOREIGN KEY'].filter(key => types.has(key));
      }
    }
    indexes.sort((a,b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return {columns, indexes};
  } catch (error) {
    if (!live()) throw error;
    const basic = async (sql: string) => {
      const rows = await run(sql);
      check(rows.every(r => r?.column_name && r.data_type));
      return rows;
    };
    let rows;
    try { rows = await basic(fallback); }
    catch (error) {
      if (engine === 'clickhouse') throw error;
      try {
        rows = await basic(`SELECT column_name, data_type FROM information_schema.columns
          WHERE table_catalog = ${d} AND table_schema = ${s} AND table_name = ${t} ORDER BY ordinal_position`);
      } catch {
        const name = [db,schema,table].map(v => '"' + v.replace(/"/g,'""') + '"').join('.');
        rows = (await run('DESCRIBE ' + name)).map(r => ({
          column_name: r.column_name || r.Field || r.name, data_type: r.column_type || r.Type || r.type
        }));
        check(rows.every(r => r.column_name && r.data_type));
      }
    }
    return {columns: rows, indexes: []};
  }
}
