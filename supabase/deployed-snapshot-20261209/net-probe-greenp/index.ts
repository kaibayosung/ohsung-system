// net-probe-greenp: 그린ERP(greenpweb.co.kr) 연결 진단용(읽기 전용). 이 함수가 실행된 지역·출구 IP와
// 그린ERP 접속 결과(DNS·첫 화면·로그인 키 요청)만 돌려준다. 자격증명은 쓰지 않는다.
async function timed(fn: () => Promise<any>, ms: number) {
  const t0 = Date.now();
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), ms);
  try { const r = await fn.call(null, ac.signal); return { ok: true, ms: Date.now() - t0, ...r }; }
  catch (e) { return { ok: false, ms: Date.now() - t0, error: String((e as Error)?.message || e).slice(0, 200) }; }
  finally { clearTimeout(to); }
}
Deno.serve(async (req) => {
  const out: Record<string, unknown> = { region: Deno.env.get('SB_REGION') || null, at: new Date().toISOString() };
  out.egress = await timed(async (signal: AbortSignal) => { const r = await fetch('https://api.ipify.org?format=json', { signal }); return { ip: (await r.json()).ip }; }, 8000);
  out.dns = await timed(async () => ({ a: await Deno.resolveDns('greenpweb.co.kr', 'A') }), 8000);
  out.home = await timed(async (signal: AbortSignal) => { const r = await fetch('http://greenpweb.co.kr/', { signal, redirect: 'manual' }); const t = await r.text(); return { status: r.status, server: r.headers.get('server'), len: t.length, head: t.slice(0, 160) }; }, 15000);
  out.loginKey = await timed(async (signal: AbortSignal) => { const r = await fetch('http://greenpweb.co.kr/greenp/pmem/login_do.php', { method: 'POST', signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'submitType=create_key' }); const t = await r.text(); return { status: r.status, server: r.headers.get('server'), isJson: t.trim().startsWith('{'), head: t.slice(0, 120) }; }, 15000);
  return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
});
