// sync-health (2026-10-14 신규): 그린ERP ↔ 대시보드 연동 점검 데이터.
// GET  → 싱크 상태 + 점검 5가지(누락·그린ERP에서 사라진 줄·날짜 불일치·중복·완료 상태 불일치) + 열린 알림.
//        읽기 전용. 대시보드 DB는 SELECT만 한다.
// POST {action:"resolve", ids:[orphan id...], resolution:"deleted_by_user"|"ignored"}
//        → 로그인한 직원(Supabase Auth 토큰)만. 정리 목록에서 처리 완료로 표시하고 싱크 로그를 은퇴시켜
//          다시 목록에 올라오지 않게 한다. 대시보드 줄 자체는 지우지 않는다(삭제는 사람이 SQL로 직접).
import { createClient } from "jsr:@supabase/supabase-js@2";
import { Client as MysqlClient } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function todayKST(): string { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
function addDays(d: string, n: number): string { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function ds(v: any): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}
function ts(v: any): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 16).replace("T", " ");
  return String(v).slice(0, 16).replace("T", " ");
}
function family(w: any): string { const s = String(w ?? "").toUpperCase(); return s.startsWith("SLITING") ? "SL" : s; }
function isCoilLike(p: any): boolean { const s = String(p ?? "").trim(); return s.length >= 6 && /\d/.test(s); }
const LINE: Record<string, string> = { SLITING: "슬리터1", SLITING2: "슬리터2", LEVELLING: "레벨링" };

async function mysql(): Promise<MysqlClient> {
  return await new MysqlClient().connect({
    hostname: Deno.env.get("LEVELER_DB_HOST") || "",
    port: parseInt(Deno.env.get("LEVELER_DB_PORT") || "", 10),
    username: Deno.env.get("LEVELER_DB_USER") || "",
    password: Deno.env.get("LEVELER_DB_PASS") || "",
    db: Deno.env.get("LEVELER_DB_NAME") || "",
    timeout: 10000,
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (req.method === "POST") {
    try {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u, error: uErr } = await sb.auth.getUser(token);
      if (uErr || !u?.user) return json({ ok: false, error: "로그인이 필요합니다" }, 401);
      const body = await req.json();
      if (body?.action !== "resolve") return json({ ok: false, error: "알 수 없는 요청" }, 400);
      const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((x: number) => Number.isFinite(x)).slice(0, 200);
      const resolution = ["deleted_by_user", "ignored"].includes(body.resolution) ? body.resolution : "deleted_by_user";
      if (ids.length === 0) return json({ ok: false, error: "선택한 줄이 없습니다" }, 400);
      const { data: rows, error } = await sb.from("dashboard_sync_orphans")
        .update({ resolved_at: new Date().toISOString(), resolution, note: `처리: ${u.user.email ?? u.user.id}` })
        .in("id", ids).is("resolved_at", null).select("id, log_id");
      if (error) throw new Error(error.message);
      const logIds = (rows || []).map((r: any) => r.log_id).filter((x: any) => x !== null);
      if (logIds.length > 0) {
        await sb.from("dashboard_sync_log").update({ retired_at: new Date().toISOString(), retired_reason: "orphan_" + resolution })
          .in("id", logIds).is("retired_at", null);
      }
      return json({ ok: true, resolved: (rows || []).length });
    } catch (e) {
      return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
    }
  }

  const today = todayKST();
  const from30 = addDays(today, -30);
  const out: Record<string, any> = { ok: true, today, generatedAt: new Date().toISOString() };
  let db: MysqlClient | null = null;
  try {
    // ---- 싱크 상태
    const { data: runs } = await sb.from("dashboard_sync_runs").select("run_at, ok, error, details")
      .order("id", { ascending: false }).limit(60);
    const last = (runs || [])[0];
    const lastOk = (runs || []).find((r: any) => r.ok);
    const hourAgo = Date.now() - 3600000;
    const recent = (runs || []).filter((r: any) => new Date(r.run_at).getTime() > hourAgo);
    out.sync = {
      lastRunAt: last?.run_at ?? null,
      lastOkAt: lastOk?.run_at ?? null,
      version: last?.details?.version ?? null,
      lastError: last && !last.ok ? last.error : null,
      runsLastHour: recent.length,
      failsLastHour: recent.filter((r: any) => !r.ok).length,
      truncLastHour: recent.filter((r: any) => r.details?.listComplete === false).length,
      headWarnings: last?.details?.heal?.warnings ?? [],
    };
    const { data: alerts } = await sb.from("dashboard_sync_alerts").select("id, kind, message, created_at, last_seen_at").is("resolved_at", null).order("created_at");
    out.alerts = alerts || [];

    // ---- 기준 데이터
    const { data: logs } = await sb.from("dashboard_sync_log")
      .select("id, mjunp, mdate, work_type, dashboard_erp_id, company_name, product_name, retired_at")
      .gte("mdate", from30).eq("seeded", false);
    const { data: mirror } = await sb.from("greenp_joborders")
      .select("joborder_date, joborder_no, work_type, status_code, company_name").gte("joborder_date", from30);
    const key = (d: any, n: any, w: any) => `${d}|${n}|${w}`;
    const logKeys = new Set((logs || []).map((l: any) => key(l.mdate, l.mjunp, l.work_type)));
    const mirrorMap = new Map((mirror || []).map((g: any) => [key(g.joborder_date, g.joborder_no, g.work_type), g]));

    // ---- 1) 누락: 그린ERP(미러)에 있는데 대시보드에 올린 기록 없음 (10/1 이후, 작업지시서 미완료만 — 완료된 옛 건은 싱크 이전 데이터)
    out.missing = (mirror || [])
      .filter((g: any) => g.joborder_date >= "2026-10-01" && !logKeys.has(key(g.joborder_date, g.joborder_no, g.work_type)))
      .map((g: any) => ({ date: g.joborder_date, no: g.joborder_no, line: LINE[g.work_type] ?? g.work_type, company: g.company_name, erpDone: g.status_code === "3" }))
      .sort((a: any, b: any) => (a.date + a.no).localeCompare(b.date + b.no));

    // ---- 2) 그린ERP에서 사라진 줄 (정리 목록) + 대시보드 현재 상태
    const { data: orph } = await sb.from("dashboard_sync_orphans")
      .select("id, log_id, mdate, mjunp, work_type, dashboard_erp_id, company_name, product_name, source, first_missing_at, note")
      .is("resolved_at", null).order("mdate", { ascending: false }).limit(500);
    db = await mysql();
    const erpIds = [...new Set((orph || []).map((o: any) => Number(o.dashboard_erp_id)).filter((x) => Number.isFinite(x)))];
    const board = new Map<number, any>();
    if (erpIds.length > 0) {
      const ph = erpIds.map(() => "?").join(",");
      const r = await db.execute(`SELECT id, status, started_at, work_date, work_type, product_name FROM erp_data WHERE id IN (${ph})`, erpIds);
      for (const x of (r.rows || []) as any[]) board.set(Number(x.id), x);
    }
    out.orphans = (orph || []).map((o: any) => {
      const b = board.get(Number(o.dashboard_erp_id));
      const status = b ? String(b.status) : "없음";
      const started = !!(b && b.started_at);
      return {
        id: o.id, erpId: o.dashboard_erp_id, mdate: o.mdate, no: o.mjunp || null, line: LINE[o.work_type] ?? o.work_type,
        company: o.company_name, product: o.product_name ?? b?.product_name ?? null, source: o.source,
        boardStatus: status, boardDate: b ? ds(b.work_date) : null, started,
        actionable: !!b && status === "준비" && !started,
        noLog: o.log_id === null,
      };
    });

    // ---- 3) 날짜 불일치: 최근 14일 완료 작업 중 시작일 ≠ 대시보드 날짜
    const from14 = addDays(today, -14);
    const r3 = await db.execute(
      `SELECT id, work_type, work_date, started_at, update_time, company_name, product_name FROM erp_data WHERE status='완료' AND started_at >= ? ORDER BY id`,
      [from14 + " 00:00:00"],
    );
    const done = (r3.rows || []) as any[];
    const doneByDayCoil = new Set(done.map((x) => `${ds(x.work_date)}|${String(x.company_name).trim()}|${String(x.product_name).trim().toUpperCase()}|${family(x.work_type)}`));
    out.dateMismatch = done.filter((x) => ds(x.started_at) !== ds(x.work_date)).map((x) => {
      const sd = ds(x.started_at);
      const covered = doneByDayCoil.has(`${sd}|${String(x.company_name).trim()}|${String(x.product_name).trim().toUpperCase()}|${family(x.work_type)}`);
      return { erpId: x.id, line: LINE[x.work_type] ?? x.work_type, product: x.product_name, company: x.company_name, boardDate: ds(x.work_date), startedDate: sd, startedAt: ts(x.started_at), coveredBySameCoil: covered };
    });

    // ---- 4) 중복: 오늘 보드에 같은 코일(같은 공정) 2줄 이상
    const r4 = await db.execute(`SELECT id, work_type, status, started_at, company_name, product_name FROM erp_data WHERE work_date = ?`, [today]);
    const groups = new Map<string, any[]>();
    for (const x of (r4.rows || []) as any[]) {
      if (!isCoilLike(x.product_name)) continue;
      const k = `${String(x.company_name).trim()}|${String(x.product_name).trim().toUpperCase()}|${family(x.work_type)}`;
      const a = groups.get(k) || []; a.push(x); groups.set(k, a);
    }
    out.duplicates = [...groups.values()].filter((g) => g.length > 1).map((g) => ({
      product: g[0].product_name, company: g[0].company_name,
      rows: g.map((x) => ({ erpId: x.id, line: LINE[x.work_type] ?? x.work_type, status: x.status, started: !!x.started_at })),
    }));
    out.todayBoardCount = ((r4.rows || []) as any[]).length;

    // ---- 5) 완료 상태 불일치: 그린ERP는 작업완료(3)인데 대시보드는 '준비'·미시작 (최근 30일, 은퇴 안 된 로그)
    const activeLogs = (logs || []).filter((l: any) => !l.retired_at && l.dashboard_erp_id);
    const doneInErp = activeLogs.filter((l: any) => mirrorMap.get(key(l.mdate, l.mjunp, l.work_type))?.status_code === "3");
    const ids5 = [...new Set(doneInErp.map((l: any) => Number(l.dashboard_erp_id)))];
    out.statusMismatch = [];
    if (ids5.length > 0) {
      const ph = ids5.map(() => "?").join(",");
      const r5 = await db.execute(`SELECT id, status, started_at, work_date, work_type, product_name, company_name FROM erp_data WHERE id IN (${ph})`, ids5);
      out.statusMismatch = ((r5.rows || []) as any[]).filter((x) => String(x.status) === "준비" && !x.started_at).map((x) => ({
        erpId: x.id, line: LINE[x.work_type] ?? x.work_type, product: x.product_name, company: x.company_name, boardDate: ds(x.work_date),
      }));
    }

    out.counts = {
      missing: out.missing.filter((m: any) => !m.erpDone).length,
      orphansActionable: out.orphans.filter((o: any) => o.actionable).length,
      dateMismatch: out.dateMismatch.filter((d: any) => !d.coveredBySameCoil).length,
      duplicates: out.duplicates.length,
      statusMismatch: out.statusMismatch.length,
    };
    return json(out);
  } catch (e) {
    return json({ ...out, ok: false, error: String((e as Error)?.message || e) }, 500);
  } finally {
    if (db) { try { await db.close(); } catch (_e) { /* ignore */ } }
  }
});
