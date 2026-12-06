// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useMcpBridge, type McpCommand } from '../../src/mcp/useMcpBridge';

const { invoke, listen, getToken } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getToken: vi.fn(),
}));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));
vi.mock('../../src/utils/vaultStorage', () => ({ getOrCreateMcpToken: getToken }));

type CommandEvent = { payload: { generation: string; id: string; command: McpCommand } };
type Listener = (event: CommandEvent) => Promise<void>;

it('serializes enable clicks, drops stale replies on stop, and reconnects with the same token', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invoke.mockReset().mockResolvedValue(undefined);
  listen.mockReset();
  getToken.mockReset();
  const container = document.createElement('div');
  const root = createRoot(container);
  const token = 'a'.repeat(64);
  let resolveToken!: (value: string) => void;
  getToken.mockReturnValueOnce(new Promise<string>(resolve => { resolveToken = resolve; }))
    .mockResolvedValue(token);
  const listeners: Listener[] = [];
  const unlisten = vi.fn();
  listen.mockImplementation(async (_event: string, callback: Listener) => {
    listeners.push(callback);
    return unlisten;
  });

  let finish!: (value: unknown) => void;
  let inFlightSignal!: AbortSignal;
  const dispatch = vi.fn((_command: McpCommand, signal: AbortSignal) => {
    inFlightSignal = signal;
    return new Promise(resolve => { finish = resolve; });
  });
  const reset = vi.fn();
  let bridge!: ReturnType<typeof useMcpBridge>;
  function Fixture() {
    bridge = useMcpBridge(dispatch, reset);
    return <output>{String(bridge.enabled)}:{String(bridge.pending)}</output>;
  }

  try {
    await act(async () => root.render(<Fixture />));
    let enabling!: Promise<void>;
    await act(async () => {
      enabling = bridge.set(true);
      await bridge.set(true);
    });
    expect(bridge.pending).toBe(true);
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => { resolveToken(token); await enabling; });
    expect(bridge.enabled).toBe(true);
    expect(bridge.pending).toBe(false);
    const first = invoke.mock.calls.find(([name]) => name === 'mcp_start')![1];
    expect(first.token).toBe(token);

    const event = (generation: string, id: string): CommandEvent => ({
      payload: { generation, id, command: { tool: 'get_active_tab' } },
    });
    const oldReply = listeners[0](event(first.generation, 'old'));
    expect(dispatch).toHaveBeenCalledTimes(1);
    await act(async () => { await bridge.set(false); });
    expect(inFlightSignal.aborted).toBe(true);
    expect(bridge.enabled).toBe(false);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(unlisten).toHaveBeenCalledTimes(1);
    finish({ sql: 'SELECT 1' });
    await oldReply;
    expect(invoke.mock.calls.some(([name]) => name === 'mcp_reply')).toBe(false);

    await act(async () => { await bridge.set(true); });
    const starts = invoke.mock.calls.filter(([name]) => name === 'mcp_start');
    const second = starts[1][1];
    expect(second.token).toBe(token);
    expect(second.generation).not.toBe(first.generation);
    await listeners[1](event(first.generation, 'stale'));
    expect(dispatch).toHaveBeenCalledTimes(1);
    const reply = listeners[1](event(second.generation, 'new'));
    finish({ sql: 'SELECT 2' });
    await reply;
    expect(invoke).toHaveBeenCalledWith('mcp_reply', {
      id: 'new', reply: { ok: 'success', value: { sql: 'SELECT 2' } },
    });
    await act(async () => { await bridge.set(false); });
    expect(bridge.enabled).toBe(false);
    expect(reset).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
