// 진단 완료(2026-11-19) — 비활성화. 영상 바이트를 더 이상 중계하지 않음.
Deno.serve(() => new Response(JSON.stringify({ ok: false, disabled: true }), { status: 410, headers: { "Content-Type": "application/json" } }));
