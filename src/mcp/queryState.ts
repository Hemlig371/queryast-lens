import type { RunHandle } from '../utils/queryRun';
import type { EngineUpdates } from '../utils/tabResultState';
import type { Range } from './useMcpBridge';

export type QueryPayload = {
  duckDbResults: any[] | null;
  resultColumns: string[] | null;
  resultColumnTypes: Record<string, string>;
  queryExecutionDuration: string | null;
  duckDbError: string | null;
  duckDbPage: number;
};

export function validateRange(sql: string, range: Range) {
  const { from, to } = range;
  const splitsPair = (offset: number) =>
    /[\uD800-\uDBFF]/.test(sql.charAt(offset - 1)) && /[\uDC00-\uDFFF]/.test(sql.charAt(offset));
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > to ||
    to > sql.length || splitsPair(from) || splitsPair(to)) {
    throw new Error('INVALID_RANGE');
  }
}

export interface QueryObservation {
  start(run: RunHandle): void;
  update(updates: EngineUpdates): void;
}

type Status = 'running' | 'cancelling' | 'cancelled' | 'completed' | 'failed';
type Entry = ReturnType<typeof createEntry>;

function createEntry(query_id: string) {
  let run: RunHandle | undefined;
  let status: Status = 'running';
  let disposed = false;
  const waiters = new Set<() => void>();
  const payload: QueryPayload = {
    duckDbResults: null, resultColumns: null, resultColumnTypes: {},
    queryExecutionDuration: null, duckDbError: null, duckDbPage: 1,
  };
  return {
    observation: {
      start(handle) { run = handle; },
      update(updates) {
        if (disposed) return;
        if (updates.results !== undefined) {
          payload.duckDbResults = updates.results;
          payload.resultColumns = updates.columns ?? null;
        }
        if (updates.colTypes !== undefined) payload.resultColumnTypes = updates.colTypes;
        if (updates.duration !== undefined) payload.queryExecutionDuration = updates.duration;
        if (updates.error !== undefined) payload.duckDbError = updates.error;
      },
    } satisfies QueryObservation,
    get run() { return run; },
    dispose() {
      disposed = true;
      payload.duckDbResults = null;
      payload.resultColumnTypes = {};
      payload.resultColumns = null;
      payload.duckDbError = null;
    },
    snapshot(includeResult = false) {
      const current = status === 'running' && run?.signal.aborted ? 'cancelling' : status;
      return includeResult ? { query_id, status: current, payload } : { query_id, status: current };
    },
    finish(error?: string) {
      if (error) payload.duckDbError = error;
      status = run?.signal.aborted ? 'cancelled' : payload.duckDbError ? 'failed' : 'completed';
      waiters.forEach(finish => finish());
    },
    async wait(timeout: number, signal: AbortSignal) {
      if (!Number.isInteger(timeout) || timeout < 0 || timeout > 10000) throw new Error('INVALID_TIMEOUT');
      if (signal.aborted) throw new Error('MCP_STOPPED');
      if (status !== 'running') return this.snapshot();
      await new Promise<void>(resolveWait => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          waiters.delete(finish);
          resolveWait();
        };
        const timer = setTimeout(finish, timeout);
        signal.addEventListener('abort', finish, { once: true });
        waiters.add(finish);
      });
      if (signal.aborted) throw new Error('MCP_STOPPED');
      return this.snapshot();
    },
  };
}

export function createMcpQueries() {
  const entries = new Map<string, Entry>();
  return {
    start(execute: (observation: QueryObservation) => Promise<void> | undefined) {
      const id = crypto.randomUUID();
      const entry = createEntry(id);
      const completion = execute(entry.observation);
      if (!completion || !entry.run) throw new Error('QUERY_NOT_STARTED');
      // Keep short-lived execution identifiers for the local agent's follow-up calls.
      if (entries.size >= 16) {
        const oldest = entries.keys().next().value!;
        entries.get(oldest)?.dispose();
        entries.delete(oldest);
      }
      entries.set(id, entry);
      void completion.then(() => entry.finish(), error => entry.finish(String(error)));
      return entry.snapshot();
    },
    get(id: string) {
      const entry = entries.get(id);
      if (!entry) throw new Error('QUERY_NOT_FOUND');
      return entry;
    },
    clear() {
      entries.forEach(entry => entry.dispose());
      entries.clear();
    },
  };
}
