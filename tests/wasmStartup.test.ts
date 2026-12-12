import { afterEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  selectBundle: vi.fn(async ({base}) => base),
  createWorker: vi.fn(async () => ({terminate: vi.fn()})),
  getJsDelivrBundles: vi.fn(() => ({
    base: {mainModule:'cdn/base.wasm', mainWorker:'cdn/base.js'},
    threads: {mainModule:'cdn/threads.wasm', mainWorker:'cdn/threads.js'},
  })),
  instantiate: vi.fn(),
}));

vi.mock('@duckdb/duckdb-wasm', () => ({
  ...api,
  ConsoleLogger: class {},
  AsyncDuckDB: class {
    instantiate = api.instantiate;
    async open() {}
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

it('shares a local worker and never requests the CDN on success', async () => {
  vi.stubGlobal('window', {location: {href: 'https://lens.test/sub/index.html'}});
  const {getDuckDbWasm} = await import('../src/lib/duckdbWasm');
  const [a,b] = await Promise.all([getDuckDbWasm(),getDuckDbWasm()]);
  expect(a).toBe(b);
  expect(api.createWorker).toHaveBeenCalledTimes(1);
  expect(api.createWorker).toHaveBeenCalledWith('https://lens.test/sub/duckdb/duckdb-browser-base.worker.js');
  expect(api.getJsDelivrBundles).not.toHaveBeenCalled();
});

it('terminates an unresponsive worker and retries only the base bundle', async () => {
  vi.stubGlobal('window', {location: {href: 'https://lens.test/'}});
  vi.spyOn(console,'warn').mockImplementation(() => {});
  vi.useFakeTimers();
  const {getDuckDbWasm} = await import('../src/lib/duckdbWasm');
  const terminate = vi.fn();
  api.createWorker.mockResolvedValueOnce({terminate});
  api.instantiate.mockImplementationOnce(() => new Promise(() => {}));
  const result = getDuckDbWasm();
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(10000);
  await expect(result).resolves.toBeDefined();
  expect(terminate).toHaveBeenCalledOnce();
  expect(api.selectBundle).toHaveBeenLastCalledWith({base: {mainModule:'cdn/base.wasm',mainWorker:'cdn/base.js'}});
  expect(api.createWorker).toHaveBeenCalledTimes(2);
});
