import type { SchemaCacheEntry } from '../utils/schemaDbCache';
import { buildTableColumnsKey, type SchemaEngine } from '../utils/schemaKeys';

export type ColumnChoice = { name: string; type: string; insert: string; replace: number; quote: string };

const identifier = /"(?:""|\\.|[^"\\])*"|`(?:``|\\.|[^`\\])*`|[\p{L}_][\p{L}\p{N}\p{M}_$]*/gu;
const tail = /(?:^|[^\p{L}\p{N}\p{M}_$."`])((?:(?:"(?:""|[^"])*"|`(?:``|\\.|[^`\\])*`|[\p{L}_][\p{L}\p{N}\p{M}_$]*)\.){1,3})([\p{L}\p{N}\p{M}_$]*|"(?:""|[^"])*|`(?:``|\\.|[^`\\])*)$/u;

export function columnChoices(text: string, engine?: SchemaEngine, tables?: SchemaCacheEntry['tables'],
  cache?: SchemaCacheEntry['tableColumnsMap'], limit = 15): ColumnChoice[] {
  if (!engine || !tables || !cache || limit <= 0 || !text.includes('.')) return [];
  const match = tail.exec(text);
  if (!match) return [];
  const ch = engine === 'clickhouse';
  const fold = (v: string) => ch ? v : v.replace(/[A-Z]/g, c => c.toLowerCase());
  const unquote = (v: string, partial = false) => {
    const q = v[0];
    if (q !== '"' && q !== '`') return v;
    const value = v.slice(1, partial ? undefined : -1).replaceAll(q + q, q);
    return ch ? value.replace(/\\([\\`"])/g, '$1') : value;
  };
  if (!ch && (match[1].includes('`') || match[2].startsWith('`'))) return [];
  const parts = (match[1].match(identifier) || []).map(p => fold(unquote(p)));
  if (!parts.length || (ch && parts.length > 2)) return [];
  let candidate: typeof tables[number] | undefined;
  const name = parts[parts.length-1];
  let hasExcludedName = false;
  for (const t of tables) {
    if (t.table_name.length !== name.length || fold(t.table_name) !== name) continue;
    if (parts.length >= 2 && fold(ch ? t.database_name : t.schema_name) !== parts[parts.length-2]) continue;
    if (parts.length === 3 && fold(t.database_name) !== parts[0]) continue;
    if (t.table_type === 'Macros' || t.table_type === 'Dictionaries') {
      hasExcludedName = true;
      continue;
    }
    if (candidate) return [];
    candidate = t;
  }
  if (!candidate) return [];
  const key = (t: typeof tables[number]) => buildTableColumnsKey(engine,t.database_name,t.schema_name,t.table_name);
  const target = key(candidate);
  const columns = cache[target];
  if (!columns?.length) return [];
  if ((hasExcludedName || [candidate.database_name, candidate.schema_name, candidate.table_name].some(v => v.includes('.'))) &&
      tables.some(t => t !== candidate && key(t) === target)) return [];
  const prefix = fold(unquote(match[2], true));
  const quote = /^["`]/.test(match[2]) ? match[2][0] : ch ? '`' : '"';
  const choices: ColumnChoice[] = [];
  for (const {column_name: name, data_type: type} of columns) {
    if (!fold(name).startsWith(prefix)) continue;
    const escaped = (ch ? name.replaceAll('\\','\\\\') : name).replaceAll(quote, quote + quote);
    choices.push({name, type, insert: quote + escaped + quote, replace: match[2].length, quote});
    if (choices.length === limit) break;
  }
  return choices;
}
