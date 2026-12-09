// 2026-10-14 1회용 복구 완료(1차 13건, 2차 8건). 비활성화됨.
Deno.serve(() => new Response(JSON.stringify({ disabled: true }), { status: 410, headers: { "Content-Type": "application/json" } }));
