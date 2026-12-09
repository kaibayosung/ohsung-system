// leveler-line-swap: 슬리터1(SLITING) / 슬리터2(SLITING2) 작업 라인 배정을 서로 바꾸는
// 쓰기 전용 Edge Function입니다.
//
// 안전장치:
//  - 대상 행은 반드시 status = '준비'(미가동)여야 합니다. 이미 가동중이거나 완료된 작업은
//    조회는 되어도 UPDATE 조건(WHERE status='준비')에 걸려 변경되지 않고 409로 거부됩니다.
//  - id(erp_data PK)로 정확한 행을 지정합니다. product_name만으로는 과거 작업과 격칠
//    행이 모호해질 수 있어(레벨링/슬리팅2 다른 화면에서 이미 관측된 문제) id를 필수로 받습니다.
//  - 기본은 dry-run(commit=false) — 변경 미리보기만 반환합니다. commit=true여야 실제
//    erp_data.work_type을 UPDATE하고 line_swap_log(Supabase 자체 테이블)에 이력을 남깁니다.
//  - history=<date> 파라미터로 해당 날짜의 최근 변경 이력을 조회할 수 있습니다(화면의
//    "최근 변경 이력" 패널용, MariaDB 연결 없이 Supabase만 조회).

import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const LEVELER_DB_HOST = "FACTORY-HOST.invalid";
const LEVELER_DB_PORT = 0;
const LEVELER_DB_USER = "ohsung";
const LEVELER_DB_PASS = ""; // REDACTED: Supabase 비밀값으로 설정
const LEVELER_DB_NAME = "ohsung";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

const VALID_LINES = new Set(["SLITING", "SLITING2"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  const historyDate = url.searchParams.get("history");

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  // --- 변경 이력 조회 (MariaDB 연결 불필요) ---
  if (historyDate) {
    const { data, error } = await supabase
      .from("line_swap_log")
      .select("id, erp_id, coil_id, company_name, specification, from_line, to_line, work_date, changed_at")
      .eq("work_date", historyDate)
      .order("changed_at", { ascending: false })
      .limit(50);
    if (error) return jsonResponse({ ok: false, error: "이력 조회 실패: " + error.message }, 500);
    return jsonResponse({ ok: true, work_date: historyDate, rows: data || [] });
  }

  const idParam = url.searchParams.get("id");
  const toLine = url.searchParams.get("to");
  const coilIdHint = url.searchParams.get("coil_id");
  const commit = url.searchParams.get("commit") === "true";

  if (!idParam || !/^\d+$/.test(idParam)) {
    return jsonResponse({ ok: false, error: "id 파라미터(erp_data 행 번호)가 필요합니다." }, 400);
  }
  if (!toLine || !VALID_LINES.has(toLine)) {
    return jsonResponse({ ok: false, error: "to 파라미터는 SLITING 또는 SLITING2여야 합니다." }, 400);
  }
  const erpId = Number(idParam);

  let client: Client | null = null;
  try {
    client = await new Client().connect({
      hostname: LEVELER_DB_HOST,
      port: LEVELER_DB_PORT,
      username: LEVELER_DB_USER,
      password: LEVELER_DB_PASS,
      db: LEVELER_DB_NAME,
      timeout: 10000,
    });

    const rows = await client.query(
      `SELECT id, product_name, company_name, specification, original_weight, work_type, status, work_date
       FROM erp_data WHERE id = ? LIMIT 1`,
      [erpId],
    );
    const row = rows[0] || null;
    if (!row) {
      return jsonResponse({ ok: false, id: erpId, error: "해당 id의 작업지시서를 찾을 수 없습니다." }, 404);
    }
    if (!VALID_LINES.has(String(row.work_type))) {
      return jsonResponse({ ok: false, id: erpId, error: `이 작업은 슬리터1/2 라인이 아닙니다 (work_type=${row.work_type}).` }, 400);
    }
    if (coilIdHint && String(row.product_name) !== coilIdHint) {
      return jsonResponse({
        ok: false, id: erpId, error: "coil_id가 일치하지 않습니다. 목록을 새로고침한 뒤 다시 시도해주세요.",
        expected: coilIdHint, actual: row.product_name,
      }, 409);
    }
    if (row.status !== "준비") {
      return jsonResponse({
        ok: false, id: erpId, coil_id: row.product_name, error: "이미 가동중이거나 완료된 작업은 라인을 변경할 수 없습니다.",
        current_status: row.status,
      }, 409);
    }
    if (String(row.work_type) === toLine) {
      return jsonResponse({ ok: false, id: erpId, coil_id: row.product_name, error: "이미 해당 라인에 배정되어 있습니다." }, 400);
    }

    const fromLine = String(row.work_type);
    const preview = {
      id: erpId,
      coil_id: row.product_name,
      company_name: row.company_name,
      specification: row.specification,
      original_weight: row.original_weight,
      work_date: row.work_date,
      from: fromLine,
      to: toLine,
    };

    if (!commit) {
      return jsonResponse({ ok: true, dryRun: true, ...preview });
    }

    const updateRes = await client.execute(
      `UPDATE erp_data SET work_type = ? WHERE id = ? AND status = '준비'`,
      [toLine, erpId],
    );
    const affected = updateRes.affectedRows ?? 0;
    if (affected === 0) {
      return jsonResponse({
        ok: false, id: erpId, coil_id: row.product_name,
        error: "변경 시점에 이미 상태가 바뀌어 적용되지 않았습니다. 목록을 새로고침한 뒤 다시 시도해주세요.",
      }, 409);
    }

    const { error: logError } = await supabase.from("line_swap_log").insert({
      erp_id: erpId,
      coil_id: row.product_name,
      company_name: row.company_name,
      specification: row.specification,
      from_line: fromLine,
      to_line: toLine,
      work_date: row.work_date,
      source: "slitter-line-swap-page",
    });

    return jsonResponse({ ok: true, dryRun: false, committed: true, ...preview, logError: logError ? logError.message : null });
  } catch (err) {
    return jsonResponse({ ok: false, error: String((err as Error)?.message || err) }, 500);
  } finally {
    if (client) {
      try { await client.close(); } catch (_e) { /* ignore */ }
    }
  }
});
