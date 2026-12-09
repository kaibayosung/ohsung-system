// 임시: TCP 포트 열림 여부만 확인(인증·데이터 전송 없음). 확인 후 삭제 예정.
Deno.serve(async () => {
  const targets = [
    ["FACTORY-HOST.invalid", 5432], ["FACTORY-HOST.invalid", 35432], ["FACTORY-HOST.invalid", 15432], ["FACTORY-HOST.invalid", 0],
    ["ohsung-ai.iptime.org", 5432], ["ohsung2.iptime.org", 5432], ["ohsungsteel.iptime.org", 5432],
  ] as const;
  const out: Record<string, string> = {};
  await Promise.all(targets.map(async ([h, p]) => {
    const t0 = Date.now();
    try {
      const c = await Promise.race([Deno.connect({ hostname: h, port: p }), new Promise<never>((_, r) => setTimeout(() => r(new Error("timeout")), 5000))]);
      (c as Deno.Conn).close(); out[`${h}:${p}`] = `open (${Date.now() - t0}ms)`;
    } catch (e) { out[`${h}:${p}`] = String((e as Error).message).slice(0, 80); }
  }));
  return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json" } });
});
