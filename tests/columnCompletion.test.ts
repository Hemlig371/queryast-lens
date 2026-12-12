import { expect, it } from 'vitest';
import { columnChoices } from '../src/editor/columnCompletion';

const table = {database_name:'db', schema_name:'main', table_name:'orders', table_type:'Tables' as const};
const columns = [{column_name:'Id',data_type:'INTEGER'},{column_name:'a"b',data_type:'TEXT'}];
const cache = {'duckdb:db.main.orders':columns};

it('resolves unique DuckDB names and replaces only the partial column', () => {
  for (const q of ['orders.', 'main.ORDERS.', '"db"."main"."orders".']) {
    const text = 'SELECT ' + q + 'i';
    const [choice] = columnChoices(text,'duckdb',[table],cache);
    expect(choice.type).toBe('INTEGER');
    expect(text.slice(0, -choice.replace) + choice.insert).toBe('SELECT ' + q + '"Id"');
  }
  expect(columnChoices('orders."a','duckdb',[table],cache)[0].insert).toBe('"a""b"');
  expect(columnChoices('orders.','duckdb',[table],cache,1)).toHaveLength(1);
});

it('refuses ambiguous, missing, macro and colliding identities', () => {
  const other = {...table,database_name:'db2'};
  expect(columnChoices('orders.','duckdb',[table,other],cache)).toEqual([]);
  expect(columnChoices('db.main.orders.','duckdb',[table,other],cache)).toHaveLength(2);
  expect(columnChoices('orders.','duckdb',[table],{})).toEqual([]);
  expect(columnChoices('orders.','duckdb',[{...table,table_type:'Macros'}],cache)).toEqual([]);
  expect(columnChoices('orders.','duckdb',[table, {...table,table_type:'Macros'}],cache)).toEqual([]);
  const dotted = {...table,schema_name:'s.a'};
  const collision = {...table,schema_name:'s',table_name:'a.orders'};
  expect(columnChoices('db."s.a".orders.','duckdb',[dotted,collision],{'duckdb:db.s.a.orders':columns})).toEqual([]);
});

it('matches ClickHouse database and view case exactly and escapes names', () => {
  const views = [{...table,table_type:'Views' as const,schema_name:'db',table_name:'my.view'}];
  const map = {'clickhouse:db.db.my.view':[{column_name:'a`b',data_type:'String'}]};
  expect(columnChoices('db.`my.view`.a','clickhouse',views,map)[0].insert).toBe('`a``b`');
  expect(columnChoices('DB.`my.view`.','clickhouse',views,map)).toEqual([]);
});
