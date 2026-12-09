// 2026-10-12 v12 사전 검증용(dry-run) 임시 함수 — 검증 완료 후 비활성화. 실제 동기화는 dashboard-instant-sync.
Deno.serve(() => new Response(JSON.stringify({ ok: false, error: "retired: use dashboard-instant-sync" }), { status: 410, headers: { "Content-Type": "application/json" } }));
