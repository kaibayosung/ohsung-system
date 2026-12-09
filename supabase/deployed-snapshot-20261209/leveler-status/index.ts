import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const DB_HOST = "FACTORY-HOST.invalid";
const DB_PORT = 0;
const DB_USER = "ohsung";
const DB_PASS = ""; // REDACTED: Supabase 비밀값으로 설정
const DB_NAME = "ohsung";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

function kstToday(): string {
  return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
}

// 레벨러 AI 헬퍼에서 코일을 선택하면 호출되는 '상태 쓰기' 전용 엔드포인트.
// action: start(진행중, 기본) | done(완료) | ready(준비로 되돌림, 테스트/취소용).
// '선택한 코일만' 바꾸고 다른 코일은 건드리지 않는다.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const url = new URL(req.url);
  let coilId = url.searchParams.get("coil_id") || "";
  let workDate = url.searchParams.get("work_date") || "";
  let idParam = url.searchParams.get("id") || "";
  let action = url.searchParams.get("action") || "start"; // start | done | ready

  if (req.method === "POST") {
    try {
      const b = await req.json();
      if (b && typeof b === "object") {
        coilId = b.coil_id ?? coilId;
        workDate = b.work_date ?? workDate;
        idParam = b.id != null ? String(b.id) : idParam;
        action = b.action ?? action;
      }
    } catch (_e) { /* body 없을 수 있음 */ }
  }

  if (!coilId && !idParam) {
    return json({ ok: false, error: "coil_id 또는 id가 필요합니다." }, 400);
  }
  if (!workDate) workDate = kstToday();

  const statusMap: Record<string, string> = { start: "진행중", done: "완료", ready: "준비" };
  const newStatus = statusMap[action] || "진행중";

  let client: Client | null = null;
  try {
    client = await new Client().connect({
      hostname: DB_HOST, port: DB_PORT, username: DB_USER,
      password: DB_PASS, db: DB_NAME, timeout: 15000,
    });

    // 대상 행 1건 선택 — LEVELLING. start는 완료 아닌 행만, done/ready는 상태 무관.
    let target: Record<string, unknown> | null = null;
    if (idParam) {
      const r = await client.query(
        `SELECT id, product_name, company_name, status, work_date FROM erp_data
         WHERE id = ? AND work_type = 'LEVELLING' LIMIT 1`,
        [idParam],
      );
      target = (r as Array<Record<string, unknown>>)[0] || null;
    }
    if (!target && coilId) {
      const statusCond = action === "start" ? "AND status <> '완료'" : "";
      const r = await client.query(
        `SELECT id, product_name, company_name, status, work_date FROM erp_data
         WHERE product_name = ? AND work_type = 'LEVELLING' ${statusCond}
         ORDER BY (work_date = ?) DESC, work_date DESC, update_time DESC
         LIMIT 1`,
        [coilId, workDate],
      );
      target = (r as Array<Record<string, unknown>>)[0] || null;
    }

    if (!target) {
      return json({ ok: false, coil_id: coilId, work_date: workDate,
        error: "해당 코일의 LEVELLING 작업지시서를 찾을 수 없습니다." }, 404);
    }

    const beforeStatus = String(target.status ?? "");
    const targetId = target.id;

    let updSql: string;
    if (action === "done") updSql = `UPDATE erp_data SET status = '완료' WHERE id = ?`;
    else if (action === "ready") updSql = `UPDATE erp_data SET status = '준비', started_at = NULL WHERE id = ?`;
    else updSql = `UPDATE erp_data SET status = '진행중', started_at = NOW() WHERE id = ?`;

    const res = await client.execute(updSql, [targetId]);

    return json({
      ok: true,
      action,
      id: targetId,
      coil_id: target.product_name,
      company_name: target.company_name,
      work_date: target.work_date,
      before_status: beforeStatus,
      after_status: newStatus,
      affected: res.affectedRows ?? 0,
    });
  } catch (err) {
    return json({ ok: false, error: String((err as Error)?.message || err) }, 500);
  } finally {
    if (client) { try { await client.close(); } catch (_e) { /* ignore */ } }
  }
});
