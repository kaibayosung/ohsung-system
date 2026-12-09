// leveler-pad-v3 — 레벨러 AI 헬퍼 v3·작업 점검판 전용 브리지 (기존 leveler-pad와 분리, 박스별 장수 계산 포함).
// 한줌 백엔드의 기존 API를 서버에서 호출한다(한줌 소스는 수정하지 않음). 상태 조회는 MariaDB 직접 읽기.
//  GET  ?action=state[&date=YYYY-MM-DD][&coil=X]  LEVELLING 작업지시 + ING_DATA + counts(박스별 장수)
//  GET  ?action=probe                             한줌 /api 도달 확인(읽기 전용)
//  POST {action:'start',   coil, box}             = PAD '확인'  : erp start + 녹화 구간 시작
//  POST {action:'switch',  coil, from, to}        = PAD 박스전환: complete-box(from) → switch-box(to) → 녹화 종료/시작
//  POST {action:'complete',coil, box, count, plc, plan} = PAD '작업완료' + 확정 장수 기록
//  POST {action:'ack', kind:'alarm_ack'|'setting_ack', coil, box, data} = 현장 확인 기록(점검판)
//
// 장수 계산(설비 장수 카운터 없음 → PLC 이동길이 리셋 = 1장):
//  박스 구간 = recording_segment(한줌 녹화 구간) + 헬퍼 이벤트(box_start/box_end)를 박스별로 합친 시작~끝.
//  구간 안 절단 → 그 박스 / 구간 밖(박스 끝난 뒤 다음 박스 시작 전) → 다음에 시작된 박스로 소급 /
//  다음 박스가 아직 없으면 '미배정'(화면 경고). 모든 시각은 KST 문자열(MariaDB는 KST 저장).
import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const API = Deno.env.get("HANJUM_API_BASE") || "";
const SB = Deno.env.get("SUPABASE_URL") || "";
const SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ALLOW = [/^https:\/\/ohsung-system(-[a-z0-9-]+)?\.vercel\.app$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/FACTORY-HOST\.invalid(:\d+)?$/];
const SCAN = 30000; // LEVELING_DATA 최근 ID 범위(약 2초 간격 → 16시간)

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
const kstNow = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");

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

// ---- Supabase 이벤트 (박스 시작/끝, 확정 장수) ----
async function sbInsert(row: Record<string, unknown>) {
  if (!SB || !SK) return false;
  try {
    const r = await fetch(SB + "/rest/v1/leveler_helper_events", {
      method: "POST",
      headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(row),
    });
    return r.ok;
  } catch { return false; }
}
async function sbEvents(coil: string): Promise<any[]> {
  if (!SB || !SK || !coil) return [];
  try {
    const q = "coil=eq." + encodeURIComponent(coil) + "&kind=in.(box_start,box_end,box_count)&test=eq.false&order=id.asc&limit=300&select=id,box,kind,data,created_at";
    const r = await fetch(SB + "/rest/v1/leveler_helper_events?" + q, { headers: { apikey: SK, Authorization: "Bearer " + SK } });
    return r.ok ? await r.json() : [];
  } catch { return []; }
}
function ev(date: string, coil: string, box: number | null, kind: string, data: Record<string, unknown>, device?: string) {
  return sbInsert({ work_date: date, coil, box, kind, data: { at: kstNow(), ...data }, device: device || "ai-helper-v3" });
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

const doneSet = (s: unknown) => { const o: Record<number, 1> = {}; String(s || "").split(",").forEach((x) => { const n = parseInt(x, 10); if (n) o[n] = 1; }); return o; };

// ---- 박스별 장수 ----
async function readCounts(cl: Client, coil: string, date: string, st: { rows: any; ing: any }) {
  const row = (st.rows as any[]).find((r) => r.product_name === coil) || null;
  const done = doneSet(row?.completed_boxes);
  const active = row?.status === "진행중";

  // 1) 박스 구간: 한줌 녹화 구간 + 헬퍼 이벤트
  const W: Record<number, { box: number; s: string | null; e: string | null; open: boolean }> = {};
  const put = (b: number, s: string | null, e: string | null, open: boolean) => {
    if (!b) return;
    const w = W[b] || (W[b] = { box: b, s: null, e: null, open: false });
    if (s && (!w.s || s < w.s)) w.s = s;
    if (e && (!w.e || e > w.e)) w.e = e;
    if (open) w.open = true;
  };
  let segErr: string | null = null;
  try {
    const segs = await cl.query(
      `SELECT box_id b, DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') s, DATE_FORMAT(ended_at,'%Y-%m-%d %H:%i:%s') e, close_reason r
       FROM recording_segment WHERE coil_id=? AND started_at >= DATE_SUB(?, INTERVAL 3 DAY) AND IFNULL(is_idle,0)=0
       ORDER BY started_at LIMIT 300`, [coil, date]);
    for (const g of segs as any[]) put(parseInt(String(g.b), 10), g.s, g.e, !g.e);
  } catch (e) { segErr = String((e as Error)?.message || e); }
  const evs = await sbEvents(coil);
  const confirmed: Record<number, any> = {};
  for (const x of evs) {
    const at = x.data?.at || null;
    if (x.kind === "box_start") put(x.box, at, null, false);
    else if (x.kind === "box_end") put(x.box, null, at, false);
    else if (x.kind === "box_count" && x.box) confirmed[x.box] = { packed: x.data?.packed ?? null, machine: x.data?.machine ?? null, at };
  }
  // 현재 박스 = ING 박스(완료 아님) → 끝 없음
  let cur: number | null = null;
  if (active) {
    const ing = st.ing;
    if (ing && ing.coil === coil && ing.box && !done[+ing.box]) cur = +ing.box;
    else {
      const ks = Object.values(W).filter((w) => !done[w.box] && w.s).sort((a, b) => (a.s! < b.s! ? 1 : -1));
      cur = ks[0]?.box ?? null;
    }
  }
  let wins = Object.values(W).filter((w) => w.s).sort((a, b) => (a.s! < b.s! ? -1 : 1));
  wins.forEach((w, i) => {
    if (w.box === cur) w.e = null;                    // 지금 하는 박스는 열려 있음
    else if (!w.e) w.e = wins[i + 1]?.s || null;      // 끝 기록이 없으면 다음 박스 시작까지
    else if (w.e > kstNow()) w.e = null;
  });
  if (!wins.length && active && cur == null && row?.started_at) cur = 1;
  if (!wins.length && cur != null && row?.started_at) wins = [{ box: cur, s: row.started_at, e: null, open: true }];

  // 2) PLC 절단(이동길이 리셋) — 이 코일 행만
  const mx = await cl.query(`SELECT MAX(ID) m FROM LEVELING_DATA`);
  const m = Number((mx as any[])[0]?.m || 0);
  const pts = await cl.query(
    `SELECT DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') t, MOVELENSV mv, CUTLENSET c FROM LEVELING_DATA
     WHERE ID > ? AND COIL_ID=? ORDER BY ID`, [m - SCAN, coil]);
  const P = pts as any[];
  const cuts: { t: string; len: number }[] = [];
  for (let i = 1; i < P.length; i++) {
    const a = Number(P[i - 1].mv), b = Number(P[i].mv);
    if (a - b > 100) cuts.push({ t: P[i].t, len: Number(P[i - 1].c) || 0 });
  }

  // 3) 배정
  const per: Record<number, { cuts: number; first: string | null; last: string | null; back: number }> = {};
  wins.forEach((w) => (per[w.box] = { cuts: 0, first: null, last: null, back: 0 }));
  const un = { n: 0, since: null as string | null, last: null as string | null };
  for (const c of cuts) {
    let b: number | null = null, back = false;
    for (const w of wins) if (c.t >= w.s! && (!w.e || c.t <= w.e)) { b = w.box; break; }
    if (b == null) { const nx = wins.find((w) => w.s! > c.t); if (nx) { b = nx.box; back = true; } }
    if (b == null) { un.n++; if (!un.since) un.since = c.t; un.last = c.t; continue; }
    const q = per[b]; q.cuts++; if (back) q.back++; if (!q.first) q.first = c.t; q.last = c.t;
  }
  const last = P[P.length - 1] || null;
  const boxes: any[] = wins.map((w) => ({ box: w.box, start: w.s, end: w.e, cuts: per[w.box].cuts, back: per[w.box].back,
      first: per[w.box].first, last: per[w.box].last, confirmed: confirmed[w.box] || null }));
  // 끝난 작업: 완료 처리됐지만 구간 기록이 없는 박스가 있으면 미배정 절단을 그 박스로 추정
  if (!active && un.n > 0) {
    const lastBox = wins.length ? Math.max(...wins.map((w) => w.box)) : 0;
    const cand = Object.keys(done).map(Number).filter((b) => !per[b] && b > lastBox).sort((a, b) => a - b)[0];
    if (cand) {
      boxes.push({ box: cand, start: un.since, end: un.last, cuts: un.n, back: 0, first: un.since, last: un.last, est: true, confirmed: confirmed[cand] || null });
      un.n = 0; un.since = null; un.last = null;
    }
  }
  return {
    coil, cur, active, done: Object.keys(done).map(Number),
    boxes,
    unassigned: un,
    total: cuts.length,
    lastCut: cuts.length ? cuts[cuts.length - 1].t : null,
    plc: last ? { at: last.t, mv: Number(last.mv), cut: Number(last.c) } : null,
    from: P[0]?.t || null,
    partial: !!(P[0] && wins[0] && P.length && P[0].t > wins[0].s! && P.length > SCAN * 0.9),
    segErr,
  };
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

  // 현장 확인 기록(불량 알림 확인·설정 확인) — DB 연결 불필요
  if (action === "ack" && req.method === "POST") {
    const coil = String(p.coil || "").trim().slice(0, 40);
    const kind = p.kind === "setting_ack" ? "setting_ack" : "alarm_ack";
    if (!coil) return json({ ok: false, error: "coil 필요" }, 400);
    const bx = p.box == null || p.box === "" ? null : (parseInt(String(p.box), 10) || null);
    let data = (p.data && typeof p.data === "object") ? p.data : {};
    if (JSON.stringify(data).length > 2000) data = { note: "too long" };
    const ok = await ev(date, coil, bx, kind, data, p.device ? String(p.device).slice(0, 40) : "run-check");
    return json({ ok });
  }

  let cl: Client | null = null;
  try {
    cl = await db();
    const withCounts = async (s: any, coil?: string | null) => {
      const c = coil || (s.rows as any[]).find((r) => r.status === "진행중")?.product_name || s.ing?.coil || null;
      if (!c) return null;
      try { return await readCounts(cl!, c, date, s); } catch (e) { return { coil: c, error: String((e as Error)?.message || e) }; }
    };
    if (action === "state") {
      const s = await readState(cl, date);
      const counts = p.counts === "0" ? null : await withCounts(s, p.coil ? String(p.coil) : null);
      return json({ ok: true, today: date, now: kstNow(), ...s, counts });
    }

    if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
    const coil = String(p.coil || "").trim();
    const id = p.id ? Number(p.id) : null;
    const job = await findJob(cl, coil, id, date);
    if (!job) return json({ ok: false, error: "해당 코일의 레벨링 작업지시서를 찾을 수 없습니다." }, 404);
    const erpId = Number(job.id);
    const box = (v: unknown) => (v === null || v === undefined || v === "" ? null : Math.max(1, Math.min(50, parseInt(String(v), 10) || 1)));
    const num = (v: unknown) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Math.round(Number(v)));
    const steps: Record<string, unknown> = {};
    const dev = p.device ? String(p.device).slice(0, 40) : undefined;

    if (action === "start") {
      const b = box(p.box);
      const r1 = await hj("POST", `/erp/${erpId}/start`, { workType: "LEVELLING", coilId: job.product_name, boxIdx: b });
      steps.start = r1;
      let r2: any = null;
      if (r1.ok) {
        await ev(date, job.product_name, b ?? 1, "box_start", { erpId, via: "start" }, dev);
        r2 = await hj("POST", "/leveling/segments/start", { erpId, boxIdx: b ?? 1 }, 35000); steps.recordStart = r2;
      }
      const s = await readState(cl, date);
      return json({ ok: r1.ok, action, erpId, coil: job.product_name, box: b, recordingOk: r1.ok ? recOk(r2) : null, steps,
        state: { ...s, counts: await withCounts(s, job.product_name) } }, r1.ok ? 200 : 502);
    }

    if (action === "switch") {
      const from = box(p.from), to = box(p.to);
      if (to == null) return json({ ok: false, error: "to(새 박스)가 필요합니다." }, 400);
      if (from != null) steps.completePrev = await hj("PATCH", `/erp/${erpId}/complete-box`, { boxIdx: from });
      const r2 = await hj("PATCH", `/erp/${erpId}/switch-box`, { boxIdx: to });
      steps.switchBox = r2;
      if (r2.ok) {
        if (from != null) {
          await ev(date, job.product_name, from, "box_end", { erpId, via: "switch" }, dev);
          const cnt = num(p.count);
          if (cnt != null) await ev(date, job.product_name, from, "box_count", { packed: cnt, machine: num(p.plc), target: num(p.plan), via: "switch" }, dev);
        }
        await ev(date, job.product_name, to, "box_start", { erpId, via: "switch" }, dev);
      }
      let recIssue = false;
      if (from != null) { const r3 = await hj("POST", "/leveling/segments/stop-for-box", { erpId, boxIdx: from, reason: "BOX_SWITCH" }, 35000); steps.recordStop = r3; if (!recOk(r3)) recIssue = true; }
      const r4 = await hj("POST", "/leveling/segments/start", { erpId, boxIdx: to }, 35000); steps.recordStart = r4; if (!recOk(r4)) recIssue = true;
      const s = await readState(cl, date);
      return json({ ok: r2.ok, action, erpId, coil: job.product_name, from, to, recordingOk: !recIssue, steps,
        state: { ...s, counts: await withCounts(s, job.product_name) } }, r2.ok ? 200 : 502);
    }

    if (action === "complete") {
      const b = box(p.box);
      const r1 = await hj("PATCH", `/erp/${erpId}/complete-box`, { boxIdx: b });
      steps.completeBox = r1;
      if (r1.ok) {
        await ev(date, job.product_name, b ?? 1, "box_end", { erpId, via: "complete" }, dev);
        const cnt = num(p.count);
        if (cnt != null) await ev(date, job.product_name, b ?? 1, "box_count", { packed: cnt, machine: num(p.plc), target: num(p.plan), via: "complete" }, dev);
      }
      const r2 = await hj("POST", "/leveling/segments/stop-for-box", { erpId, boxIdx: b ?? 1, reason: "BOX_JOB_END" }, 35000);
      steps.recordStop = r2;
      const s = await readState(cl, date);
      return json({ ok: r1.ok, action, erpId, coil: job.product_name, box: b, recordingOk: recOk(r2), steps,
        state: { ...s, counts: await withCounts(s, job.product_name) } }, r1.ok ? 200 : 502);
    }

    return json({ ok: false, error: "unknown action" }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  } finally {
    if (cl) { try { await cl.close(); } catch { /* ignore */ } }
  }
});
