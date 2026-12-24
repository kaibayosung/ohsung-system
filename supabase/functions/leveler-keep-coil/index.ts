// leveler-keep-coil — 점심에 장비를 껐다 켜도 직전 코일 번호를 저절로 이어서 보낸다(태블릿 화면이 꺼져 있어도 서버가 함).
//  GET  ?action=status           화면용: 켜짐 여부, 마지막 판단, 오늘 이어 준 기록(읽기만)
//  POST {action:'tick'}          1분마다 pg_cron 이 부름. 판단은 core.js 규칙으로만 하며, 부르는 쪽이 코일을 정할 수 없다
//  POST {action:'hold', lost}    작업자가 '다른 코일'을 눌렀을 때: 이번에는 저절로 잇지 않음
// 보내는 신호는 작업자가 '박스 시작'을 누른 것과 같다(leveler-pad-v3 start). 기존 브리지와 한줌 소스는 고치지 않는다.
// 끄기: update leveler_keep_coil_state set live=false;  (판단과 기록만 하고 보내지 않음)
import { decide, moved, tail, TILL } from "./core.js";

const SB = Deno.env.get("SUPABASE_URL")!, SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, AK = Deno.env.get("SUPABASE_ANON_KEY")!;
const H = {
  "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "https://ohsung-system.vercel.app",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: H });
const kst = () => new Date(Date.now() + 9 * 3600000).toISOString();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rest(path: string, method = "GET", body?: unknown, prefer = "return=minimal") {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    method, headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json", Prefer: prefer },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  return { ok: r.ok, status: r.status, data: r.status === 200 || r.status === 201 ? await r.json().catch(() => null) : null };
}
async function sql(s: string) {
  const r = await fetch(`${SB}/functions/v1/leveler-explore?sql=${encodeURIComponent(s)}`, { headers: { apikey: AK }, signal: AbortSignal.timeout(45000) });
  const j = await r.json();
  if (!j.rows) throw new Error(j.error || "sql");
  return j.rows;
}
const getState = async () => (await rest("leveler_keep_coil_state?id=eq.1&select=live,state")).data?.[0] || null;
const setState = (state: unknown) => rest("leveler_keep_coil_state?id=eq.1", "PATCH", { state });

async function tick() {
  const t0 = Date.now(), day = kst().slice(0, 10), now = () => kst().slice(11, 19);
  const cfg = await getState();
  if (!cfg) return { why: "off" };
  if (now() > TILL) return { why: "time" };
  let d: any = await decide(sql, day, now(), cfg.state);
  const { at: _, ...keep } = d;
  await setState({ ...keep, at: Date.now() });
  // 이을 코일이 있으면 다음 1분까지 약 7초마다 라인이 움직이는지 본다
  while (d.why === "wait" && Date.now() - t0 < 48000) {
    await wait(7000);
    if (moved(await tail(sql, day))) d = await decide(sql, day, now(), d);
  }
  if (d.why !== "go") return d;
  // 번호가 한 번 빠질 때 딱 한 번만: (lost, kind) 가 유일해서 겹쳐 불려도 두 번 보내지 않는다. '다른 코일'을 눌렀으면 이미 차 있다
  const held = await rest(`leveler_keep_coil_log?lost=eq.${encodeURIComponent(d.lost)}&kind=eq.hold&select=id`);
  if (!held.ok || held.data?.length) return { ...d, why: "held" };
  const claim = await rest("leveler_keep_coil_log", "POST", { work_date: day, kind: cfg.live ? "auto" : "dry", lost: d.lost, coil: d.coil, box: d.box, erp_id: d.id, data: d }, "return=representation");
  if (!claim.ok) return { ...d, why: "already" };
  if (!cfg.live) return { ...d, why: "dry" };
  const row = claim.data[0].id;
  let ok = false, rec: unknown = null, error: string | null = null;
  try {
    const r = await fetch(`${SB}/functions/v1/leveler-pad-v3`, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: AK },
      body: JSON.stringify({ action: "start", coil: d.coil, box: d.box, id: d.id, device: "leveler-auto" }), signal: AbortSignal.timeout(60000),
    });
    const j = await r.json(); ok = !!j.ok; rec = j.recordingOk ?? null; error = j.error || null;
  } catch (e) { error = String((e as Error)?.message || e); }
  await rest(`leveler_keep_coil_log?id=eq.${row}`, "PATCH", { ok, data: { ...d, rec, error } });
  await setState({ ...d, at: Date.now(), why: ok ? "sent" : "failed" });
  return { ...d, why: ok ? "sent" : "failed" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });
  try {
    if (req.method === "GET") {
      const [s, l] = await Promise.all([getState(), rest(`leveler_keep_coil_log?work_date=eq.${kst().slice(0, 10)}&kind=eq.auto&select=created_at,lost,coil,box,ok&order=id.desc&limit=1`)]);
      const st = s?.state && Date.now() - s.state.at < 150000 ? s.state : null;
      return json({ ok: true, live: !!s?.live, state: st && { why: st.why, coil: st.coil, box: st.box, lost: st.lost }, last: l.data?.[0] || null });
    }
    const p = await req.json().catch(() => ({}));
    if (p.action === "hold") {
      const lost = String(p.lost || ""), s = await getState();
      if (!lost || s?.state?.lost !== lost) return json({ ok: false, error: "no such wait" }, 400);
      const r = await rest("leveler_keep_coil_log", "POST", { work_date: lost.slice(0, 10), kind: "hold", lost, coil: s.state.coil, box: s.state.box });
      return json({ ok: r.ok || r.status === 409 });
    }
    if (p.action === "tick") return json({ ok: true, ...(await tick()) });
    return json({ ok: false, error: "unknown action" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e) }, 500); }
});
