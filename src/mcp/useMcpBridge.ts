import { useLayoutEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/tauri';
import { getOrCreateMcpToken } from '../utils/vaultStorage';

export interface Range { from: number; to: number }
export interface Table { database_name: string; schema_name: string; table_name: string }

type Edit = { text: string } & (
  { operation: 'replace_all' | 'append' | 'replace_selection' } |
  ({ operation: 'replace_range' } & Range)
);

export type McpCommand =
  | { tool: 'get_active_tab' }
  | { tool: 'edit_tab'; args: Edit }
  | { tool: 'get_schema'; args: { table?: Table | null } }
  | { tool: 'execute_selection'; args: { scope?: 'all' | null; range?: Range | null; sql: string } }
  | { tool: 'get_query_result'; args: { query_id?: string | null } }
  | { tool: 'wait_for_query'; args: { query_id: string; timeout_ms?: number | null } }
  | { tool: 'cancel_query'; args: { query_id: string } };

interface CommandEvent { generation: string; id: string; command: McpCommand }
interface Session {
  generation: string;
  controller: AbortController;
  accepting: boolean;
  unlisten?: () => void;
}

export function useMcpBridge(
  dispatch: (command: McpCommand, signal: AbortSignal) => unknown,
  reset: () => void,
) {
  const handlers = useRef({ dispatch, reset });
  useLayoutEffect(() => { handlers.current = { dispatch, reset }; });
  const session = useRef<Session | null>(null);
  const changing = useRef(false);
  const mounted = useRef(true);
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const active = session.current;
      if (!active) return;
      session.current = null;
      active.controller.abort();
      active.unlisten?.();
      handlers.current.reset();
      void invoke('mcp_stop').catch(() => {});
    };
  }, []);

  const set = async (enable: boolean) => {
    if (changing.current || enable === !!session.current) return;
    changing.current = true;
    setPending(true);
    try {
      if (!enable) {
        const active = session.current!;
        active.accepting = false;
        try {
          await invoke('mcp_stop');
        } catch (error) {
          active.accepting = true;
          throw error;
        }
        active.controller.abort();
        active.unlisten?.();
        session.current = null;
        handlers.current.reset();
        if (mounted.current) setEnabled(false);
        return;
      }

      const token = await getOrCreateMcpToken();
      if (!mounted.current) return;
      const active: Session = {
        generation: crypto.randomUUID(), controller: new AbortController(), accepting: true,
      };
      const signal = active.controller.signal;
      session.current = active;
      try {
        active.unlisten = await listen<CommandEvent>('lens-mcp-command', async ({ payload }) => {
          if (payload.generation !== active.generation || !active.accepting || signal.aborted) return;
          let reply;
          try {
            const value = await handlers.current.dispatch(payload.command, signal);
            reply = { ok: 'success', value };
          } catch (error) {
            reply = { ok: 'error', value: error instanceof Error ? error.message : String(error) };
          }
          if (!signal.aborted) {
            await invoke('mcp_reply', { id: payload.id, reply }).catch(() => {});
          }
        });
        if (signal.aborted) {
          active.unlisten();
          return;
        }
        await invoke('mcp_start', { generation: active.generation, token });
        if (signal.aborted) {
          await invoke('mcp_stop');
          return;
        }
        if (mounted.current) setEnabled(true);
      } catch (error) {
        active.controller.abort();
        active.unlisten?.();
        if (session.current === active) session.current = null;
        throw error;
      }
    } finally {
      changing.current = false;
      if (mounted.current) setPending(false);
    }
  };

  return { enabled, pending, set };
}
