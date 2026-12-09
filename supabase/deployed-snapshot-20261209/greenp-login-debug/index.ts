// Debug-only edge function: inspect greenpweb.co.kr's real login page
// (found at /greenp/pmem/login.php) to locate the actual AJAX submit URL,
// since the <form> tag itself has action="post" (literal string) with
// onsubmit="return false" -- meaning submission is handled entirely by JS.

const GREENP_BASE = "http://greenpweb.co.kr";

function parseSetCookie(headers: Headers): string {
  const raw = headers.get("set-cookie");
  if (!raw) return "";
  return raw.split(/,(?=[^ ]+=)/).map((c) => c.split(";")[0]).join("; ");
}

Deno.serve(async (_req) => {
  try {
    const loginPageRes = await fetch(`${GREENP_BASE}/greenp/pmem/login.php`, { redirect: "manual" });
    const loginPageHtml = await loginPageRes.text();
    const cookie1 = parseSetCookie(loginPageRes.headers);

    const scriptSrcs = [...loginPageHtml.matchAll(/<script[^>]*src=["']([^"']*)["'][^>]*>/gi)].map((m) => m[1]);
    const inlineScripts = [...loginPageHtml.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);

    return new Response(
      JSON.stringify(
        {
          ok: true,
          loginPageStatus: loginPageRes.status,
          cookie1Present: !!cookie1,
          cookie1,
          htmlLength: loginPageHtml.length,
          scriptSrcs,
          inlineScriptCount: inlineScripts.length,
          inlineScripts: inlineScripts.map((s) => s.slice(0, 3000)),
          fullHtml: loginPageHtml,
        },
        null,
        1
      ),
      { headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String((err as Error)?.message || err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
