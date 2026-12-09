export const DISTINCT_COUNT = 'distinct count';

// Match SQL tokens that can hide parentheses or aggregate names before looking
// for the spelling emitted by GenericSQLVirtualServerModel 5.9.
const tokens = /'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\r\n]*|\/\*[\s\S]*?\*\/|\$(\w*)\$[\s\S]*?\$\1\$|\bdistinct count(?=\()|\bsum(?=\()|\bOVER(?= \()|[()]/g;

export function translateDistinctCount(sql: string): string {
  if (!sql.includes(DISTINCT_COUNT + '(')) return sql;
  const matches = [...sql.matchAll(tokens)];
  const closing = new Map<number, number>();
  const parents = new Map<number, number>();
  const stack: number[] = [];
  for (const [index, [token]] of matches.entries()) {
    if (token === '(') {
      if (stack.length) parents.set(index, stack[stack.length - 1]);
      stack.push(index);
    }
    if (token === ')' && stack.length) closing.set(stack.pop()!, index);
  }

  const edits = new Map<number, string>();
  for (const [index, [token]] of matches.entries()) {
    if (token !== DISTINCT_COUNT) continue;
    edits.set(index, 'COUNT(DISTINCT ');
    edits.set(index + 1, '');

    // The model sums per-split aggregates for row sorting. Merge the
    // underlying sets here, since the same value may occur in multiple splits.
    const sumStart = parents.get(index + 1);
    if (sumStart === undefined || matches[sumStart - 1]?.[0] !== 'sum') continue;
    const sumEnd = closing.get(sumStart);
    if (sumEnd === undefined || matches[sumEnd + 1]?.[0] !== 'OVER') continue;
    const windowEnd = closing.get(sumEnd + 2);
    if (windowEnd === undefined) continue;
    edits.set(sumStart - 1, 'list_unique(flatten(list');
    edits.set(index, 'list(DISTINCT ');
    edits.set(windowEnd, ')))');
  }

  let start = 0;
  let result = '';
  for (const [index, match] of matches.entries()) {
    const replacement = edits.get(index);
    if (replacement === undefined) continue;
    result += sql.slice(start, match.index) + replacement;
    start = match.index + match[0].length;
  }
  return result + sql.slice(start);
}

export function installDistinctCount(handler: any) {
  const builder = handler.sqlBuilder;
  for (const method of ['tableDescribe', 'tableMakeView']) {
    const original = builder[method];
    builder[method] = function(...args: unknown[]) {
      const sql = original.apply(this, args);
      return typeof sql === 'string' ? translateDistinctCount(sql) : sql;
    };
  }
  const getFeatures = handler.getFeatures;
  handler.getFeatures = function() {
    const features = getFeatures.call(this);
    const aggregates = Object.fromEntries(Object.entries(features.aggregates).map(([type, names]) =>
      [type, [...(names as string[]), DISTINCT_COUNT]]));
    return {...features, aggregates};
  };
}
