// v15 시험용 복사본 — 시험 완료(2026-10-14), 비활성화됨.
Deno.serve(() => new Response(JSON.stringify({ disabled: true }), { status: 410, headers: { "Content-Type": "application/json" } }));
