// leveler-pad — 한줌 PAD(/pad/leveling, /pad/monitor) 대체용 브리지.
// 레벨러 AI 헬퍼가 PAD와 똑같은 쓰기를 하도록, 한줌 백엔드의 기존 API를 서버에서 호출한다
// (한줌 소스는 수정하지 않음). 상태 조회는 MariaDB 직접 읽기.
//  GET  ?action=state[&date=YYYY-MM-DD]   LEVELLING 작업지시 + ING_DATA(현재 박스)
//  GET  ?action=probe                     한줌 /api 도달 확인(읽기 전용)
//  POST {action:'start',   coil, box}     = PAD '확인'  : erp start + 녹화 구간 시작
//  POST {action:'switch',  coil, from, to}= PAD 박스전환: complete-box(from) → switch-box(to) → 녹화 종료/시작
//  POST {action:'complete',coil, box}     = PAD '작업완료': complete-box + 녹화 구간 종료
import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const API = Deno.env.get("HANJUM_API_BASE") || "";
const ALLOW = [/^https:\/\/ohsung-system(-[a-z0-9-]+)?\.vercel\.app$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/FACTORY-HOST\.invalid(:\d+)?$/];

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") || "";
  const ok = ALLOW.some((r) => r.test(o));
  return {
    "Access-Control-Allow-Origin": ok ? o : "https://ohsung-system.vercel.app",
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}
const kstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

async function db(): Promise<Client> {
  return await new Client().connect({
    hostname: Deno.env.get("LEVELER_DB_HOST") || "",
    port: parseInt(Deno.env.get("LEVELER_DB_PORT") || "", 10),
    username: Deno.env.get("LEVELER_DB_USER") || "",
    password: Deno.env.get("LEVELER_DB_PASS") || "", // REDACTED: Supabase 비밀값으로 설정
    db: Deno.env.get("LEVELER_DB_NAME") || "",
    timeout: 15000,
  });
}

// 한줌 백엔드 호출 (PAD의 axios 호출과 동일한 경로·본문)
async function hj(method: string, path: string, body?: unknown, timeoutMs = 15000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(API + path, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const txt = await r.text();
    let data: unknown = null;
    try { data = txt ? JSON.parse(txt) : null; } catch { data = txt.slice(0, 300); }
    return { ok: r.ok, status: r.status, data };
  } catch (e) {
    return { ok: false, status: 0, error: String((e as Error)?.message || e) };
  } finally { clearTimeout(t); }
}
const recOk = (r: any) => !!(r && r.ok && !(r.data && (r.data as any).recordingOk === false));

async function findJob(cl: Client, coil: string, id: number | null, date: string) {
  if (id) {
    const r = await cl.query(`SELECT id, product_name, company_name, status, completed_boxes, box_count, process_rule FROM erp_data WHERE id=? AND work_type='LEVELLING' LIMIT 1`, [id]);
    if ((r as any[])[0]) return (r as any[])[0];
  }
  if (!coil) return null;
  const r = await cl.query(
    `SELECT id, product_name, company_name, status, completed_boxes, box_count, process_rule FROM erp_data
     WHERE product_name=? AND work_type='LEVELLING'
     ORDER BY (status<>'완료') DESC, (work_date=?) DESC, update_time DESC LIMIT 1`, [coil, date]);
  return (r as any[])[0] || null;
}

async function readState(cl: Client, date: string) {
  const rows = await cl.query(
    `SELECT id, product_name, company_name, specification, status, completed_boxes, box_count, process_rule,
            DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') started_at, DATE_FORMAT(update_time,'%Y-%m-%d %H:%i:%s') update_time,
            DATE_FORMAT(work_date,'%Y-%m-%d') work_date
     FROM erp_data WHERE work_type='LEVELLING' AND (work_date=? OR status='진행중')
     ORDER BY (status='진행중') DESC, started_at DESC, update_time DESC LIMIT 40`, [date]);
  const ing = await cl.query(`SELECT COIL_ID coil, BOXIDX box, DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') at FROM ING_DATA WHERE WORK_TYPE='LEVELLING' LIMIT 1`);
  return { rows, ing: (ing as any[])[0] || null };
}

Deno.serve(async (req) => {
  const H = { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(req) };
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: H });
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });

  const url = new URL(req.url);
  let p: Record<string, any> = Object.fromEntries(url.searchParams.entries());
  if (req.method === "POST") { try { p = { ...p, ...(await req.json()) }; } catch { /* no body */ } }
  const action = String(p.action || "state");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || "")) ? String(p.date) : kstToday();

  if (action === "probe") {
    const a = await hj("GET", "/erp/active");
    const b = await hj("GET", "/erp/999999999");
    return json({ ok: a.ok, api: API, active: { status: a.status, n: Array.isArray(a.data) ? a.data.length : null, error: (a as any).error },
                  notfound: { status: b.status } });
  }

  let cl: Client | null = null;
  try {
    cl = await db();
    if (action === "state") {
      const s = await readState(cl, date);
      return json({ ok: true, today: date, ...s });
    }

    if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
    const coil = String(p.coil || "").trim();
    const id = p.id ? Number(p.id) : null;
    const job = await findJob(cl, coil, id, date);
    if (!job) return json({ ok: false, error: "해당 코일의 레벨링 작업지시서를 찾을 수 없습니다." }, 404);
    const erpId = Number(job.id);
    const box = (v: unknown) => (v === null || v === undefined || v === "" ? null : Math.max(1, Math.min(50, parseInt(String(v), 10) || 1)));
    const steps: Record<string, unknown> = {};

    if (action === "start") {
      const b = box(p.box);
      const r1 = await hj("POST", `/erp/${erpId}/start`, { workType: "LEVELLING", coilId: job.product_name, boxIdx: b });
      steps.start = r1;
      let r2: any = null;
      if (r1.ok) { r2 = await hj("POST", "/leveling/segments/start", { erpId, boxIdx: b ?? 1 }, 35000); steps.recordStart = r2; }
      const s = await readState(cl, date);
      return json({ ok: r1.ok, action, erpId, coil: job.product_name, box: b, recordingOk: r1.ok ? recOk(r2) : null, steps, state: s }, r1.ok ? 200 : 502);
    }

    if (action === "switch") {
      const from = box(p.from), to = box(p.to);
      if (to == null) return json({ ok: false, error: "to(새 박스)가 필요합니다." }, 400);
      if (from != null) steps.completePrev = await hj("PATCH", `/erp/${erpId}/complete-box`, { boxIdx: from });
      const r2 = await hj("PATCH", `/erp/${erpId}/switch-box`, { boxIdx: to });
      steps.switchBox = r2;
      let recIssue = false;
      if (from != null) { const r3 = await hj("POST", "/leveling/segments/stop-for-box", { erpId, boxIdx: from, reason: "BOX_SWITCH" }, 35000); steps.recordStop = r3; if (!recOk(r3)) recIssue = true; }
      const r4 = await hj("POST", "/leveling/segments/start", { erpId, boxIdx: to }, 35000); steps.recordStart = r4; if (!recOk(r4)) recIssue = true;
      const s = await readState(cl, date);
      return json({ ok: r2.ok, action, erpId, coil: job.product_name, from, to, recordingOk: !recIssue, steps, state: s }, r2.ok ? 200 : 502);
    }

    if (action === "complete") {
      const b = box(p.box);
      const r1 = await hj("PATCH", `/erp/${erpId}/complete-box`, { boxIdx: b });
      steps.completeBox = r1;
      const r2 = await hj("POST", "/leveling/segments/stop-for-box", { erpId, boxIdx: b ?? 1, reason: "BOX_JOB_END" }, 35000);
      steps.recordStop = r2;
      const s = await readState(cl, date);
      return json({ ok: r1.ok, action, erpId, coil: job.product_name, box: b, recordingOk: recOk(r2), steps, state: s }, r1.ok ? 200 : 502);
    }

    return json({ ok: false, error: "unknown action" }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  } finally {
    if (cl) { try { await cl.close(); } catch { /* ignore */ } }
  }
});
