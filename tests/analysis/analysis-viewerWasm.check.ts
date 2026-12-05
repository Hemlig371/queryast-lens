import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fetchViewerWasm} from '../../src/analysis/viewerWasm';

test('Viewer streams WASM with its MIME type and otherwise uses the original bytes', async t => {
  const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const stream = new Response(bytes, {headers: {'Content-Type': 'application/wasm'}});
  const withoutMime = new Response(bytes);
  const responses = [stream, withoutMime, new Response(null, {status:404})];
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses.shift()!);
  const url = 'tauri://localhost/assets/viewer.wasm';

  assert.equal(await fetchViewerWasm(url), stream);
  assert.deepEqual(new Uint8Array(await fetchViewerWasm(url) as ArrayBuffer), bytes);
  await assert.rejects(fetchViewerWasm(url), /HTTP 404/);
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments), [[url], [url], [url]]);
});
