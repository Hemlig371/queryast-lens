/** Normalize membership terms before the generic SQL model emits SQL. */
function withMembershipFilters<T extends {filter?: unknown[]}>(config: T): T {
  const filter = config.filter?.map(term => {
    if (!Array.isArray(term)) return term;
    const [column, operator, value] = term;
    if (operator !== 'in' && operator !== 'not in') return term;
    const values = Array.isArray(value) ? value : [value];
    const nonNull = values.filter(item => item !== null);
    // Generic SQL drops NULL list entries and omits the predicate for [].
    // In a WHERE clause a NULL entry can never make NOT IN true.
    if (!values.length) {
      return [column, `${operator} (SELECT NULL WHERE FALSE) IS`, true];
    }
    if (!nonNull.length || (operator === 'not in' && nonNull.length !== values.length)) {
      return [column, `${operator} (NULL) IS`, true];
    }
    // Perspective's wire format converts a one-element IN array to a scalar.
    if (nonNull.length === 1) return [column, operator === 'in' ? '==' : '!=', nonNull[0]];
    return term;
  });
  return filter?.some((term, index) => term !== config.filter?.[index]) ? {...config, filter} : config;
}

function normalizeFilterConfig(config: {
  filter?: unknown[];
  expressions?: Record<string, string>;
}) {
  const normalized = withMembershipFilters(config);
  const expressions = normalized.expressions;
  if (!expressions || !normalized.filter?.length) return normalized;

  // The SQL builder substitutes computed columns directly into predicates.
  // Keep the entire expression together before applying the filter operator.
  const grouped = {...expressions};
  let changed = false;
  for (const term of normalized.filter) {
    if (!Array.isArray(term) || typeof term[0] !== 'string' || !Object.hasOwn(expressions, term[0])) continue;
    const expression = expressions[term[0]];
    if (typeof expression !== 'string' || !expression.trim()) continue;
    grouped[term[0]] = `(${expression}\n)`;
    changed = true;
  }
  return changed ? {...normalized, expressions: grouped} : normalized;
}

/** Compatibility fixes scoped to the Lens handler, never to the shared DB or SDK sources. */
export function installDefaultColumns(handler: any) {
  const original = handler.tableMakeView;
  handler.tableMakeView = async function(tableId: string, viewId: string, config: any) {
    // The stock HTML exporter requests table.view() with no columns.
    const implicit = !config.columns?.length && !config.group_by?.length && !config.split_by?.length;
    const columns = implicit ? Object.keys(await this.tableSchema(tableId)) : undefined;
    return original.call(this, tableId, viewId, normalizeFilterConfig(columns ? {...config, columns} : config));
  };
  if (handler.tableDescribe) {
    const describe = handler.tableDescribe;
    handler.tableDescribe = async function(tableId: string, config: any) {
      // Opening New Column validates a blank draft: this is an inline editor
      // validation, not an executable SELECT with an empty projection.
      const blank = Object.entries(config.expressions ?? {}).filter(([,value]) => typeof value === 'string' && !value.trim());
      if (blank.length) return {expression_schema: {}, expression_errors: Object.fromEntries(blank.map(([name]) =>
        [name, {error_message: 'Enter an expression', line: 0, column: 0}]))};
      return describe.call(this, tableId, normalizeFilterConfig(config));
    };
  }
  if (handler.getFeatures) {
    const getFeatures = handler.getFeatures;
    handler.getFeatures = function() {
      const features = getFeatures.call(this);
      const aggregates = {...features.aggregates};
      // The SDK advertises the same numeric aggregates for integers and floats.
      for (const type of ['integer', 'float', 'string', 'date', 'datetime']) {
        const unsupported = ['countif', 'bool_and', 'bool_or'];
        if (type === 'float') unsupported.push('bit_and', 'bit_or', 'bit_xor', 'bitstring_agg');
        if (aggregates[type]) aggregates[type] = aggregates[type].filter((name: string) => !unsupported.includes(name));
      }
      return {...features, aggregates};
    };
  }
}
