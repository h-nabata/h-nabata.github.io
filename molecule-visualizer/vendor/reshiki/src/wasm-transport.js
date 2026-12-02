// Load pinned gzip parts as a Wasm stream, without changing the Wasm bytes.
export async function loadWasmParts(wasmUrl, count) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot decompress the ReShiki editor.');
  }
  const chunks = await Promise.all(Array.from({length: count}, async (_, index) => {
    const partUrl = `${wasmUrl.href}.gz.part${String(index).padStart(2, '0')}`;
    const response = await fetch(partUrl, {credentials: 'same-origin'});
    if (!response.ok) throw new Error(`Could not load a ReShiki editor file (${response.status}).`);
    return response.arrayBuffer();
  }));
  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream, {headers: {'Content-Type': 'application/wasm'}});
}
