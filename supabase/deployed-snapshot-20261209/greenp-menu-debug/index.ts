const GREENP_BASE = "http://greenpweb.co.kr";
Deno.serve(async (req) => {
  const url = new URL(req.url);
  const path = url.searchParams.get('path') || '/greenp/js/rsa/aes.js';
  const res = await fetch(`${GREENP_BASE}${path}`);
  const text = await res.text();
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
});
