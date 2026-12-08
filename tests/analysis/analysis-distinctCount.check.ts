import {test} from 'node:test';
import assert from 'node:assert/strict';
import {translateDistinctCount} from '../../src/analysis/distinctCount';

test('distinct count translation preserves SQL literals and quoted identifiers', () => {
  const sql = `SELECT distinct count(COALESCE("distinct count(v)", 'distinct count(v)')),
  $$distinct count(v)$$, 'a''distinct count(v)' /* distinct count(v) */`;
  assert.equal(translateDistinctCount(sql), sql.replace('distinct count(COALESCE', 'COUNT(DISTINCT COALESCE'));
});
