// ---------- videos: byte ranges ----------
// Cloudflare's static files ignore Range requests (always the whole file), and Safari won't play a video without
// them. /media/* runs through the Worker first (wrangler "run_worker_first"), which slices the requested bytes.
export async function serveMedia(request, env) {
  const head = request.method === 'HEAD';
  const res = await env.ASSETS.fetch(new Request(request.url, { method: head ? 'HEAD' : 'GET' }));
  if (!res.ok) return res;
  const headers = new Headers(res.headers);
  headers.set('accept-ranges', 'bytes');
  headers.delete('content-encoding');
  const range = request.headers.get('range');
  if (!range || head) return new Response(head ? null : res.body, { status: 200, headers });
  const buf = await res.arrayBuffer(), size = buf.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (m[1] === '' && m[2] === '')) return new Response(buf, { status: 200, headers });
  let start, end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) { headers.set('content-range', `bytes */${size}`); headers.set('content-length', '0'); return new Response(null, { status: 416, headers }); }
  headers.set('content-range', `bytes ${start}-${end}/${size}`);
  headers.set('content-length', String(end - start + 1));
  return new Response(buf.slice(start, end + 1), { status: 206, headers });
}
