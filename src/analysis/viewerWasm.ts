/** WebKit may omit Content-Type for Tauri's custom asset scheme. */
export async function fetchViewerWasm(url: string): Promise<Response | ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load Perspective WASM (HTTP ${response.status})`);
  if (response.headers.get('content-type')?.trim().toLowerCase() === 'application/wasm') {
    return response;
  }
  return response.arrayBuffer();
}
