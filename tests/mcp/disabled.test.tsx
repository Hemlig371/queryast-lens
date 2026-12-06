// @vitest-environment jsdom
import React, { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useMcpBridge } from '../../src/mcp/useMcpBridge';

const { invoke, listen, getToken } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  getToken: vi.fn(),
}));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));
vi.mock('../../src/utils/vaultStorage', () => ({ getOrCreateMcpToken: getToken }));

it('keeps MCP idle across a default mount, UI updates and unmount', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const dispatch = vi.fn();
  const reset = vi.fn();

  function Fixture({ sql }: { sql: string }) {
    const mcp = useMcpBridge(dispatch, reset);
    return <output data-mcp-enabled={mcp.enabled}>{sql}</output>;
  }

  try {
    await act(async () => root.render(<StrictMode><Fixture sql="SELECT 1" /></StrictMode>));
    expect(container.querySelector('output')?.dataset.mcpEnabled).toBe('false');
    await act(async () => root.render(<StrictMode><Fixture sql="SELECT 2" /></StrictMode>));
    expect(container.textContent).toBe('SELECT 2');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }

  for (const mock of [invoke, listen, getToken, dispatch, reset]) {
    expect(mock).not.toHaveBeenCalled();
  }
});
