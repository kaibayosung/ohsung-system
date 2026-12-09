// dashboard-price-backfill: 일회성 백필 함수.
//
// dashboard-instant-sync가 오늘 이미 등록한 작업지시서들(dashboard_sync_log)은 단가/금액을
// null로 보냈었음(v1 버그). 이 함수는 그 이미 등록된 건들을, 이미 동기화되어 있는
// greenp_joborder_detail의 단가/금액으로 다시 채워서 레벨러 대시보드의 실제 DB(erp_data,
// FACTORY-HOST.invalid MariaDB)에 직접 UPDATE합니다.
//
// 매칭: dashboard_sync_log(mdate=오늘, seeded=false, dashboard_erp_id not null)의 mjunp를
// greenp_joborder_detail(joborder_date=오늘)의 joborder_no와 조인합니다. 한 작업지시서에
// work_type이 여러 개 붙어있어 매칭이 모호한 경우(같은 joborder_no에 greenp_joborder_detail
// 행이 2개 이상)는 안전하게 건너뛰고 ambiguous로 보고합니다(잘못된 값을 넣는 것보다 나음).
//
// 기본은 dry-run(commit=false) — 매칭 결과와 UPDATE 예정 내역만 반환. commit=true여야
// 실제로 erp_data에 UPDATE를 실행합니다.

import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const LEVELER_DB_HOST = "FACTORY-HOST.invalid";
const LEVELER_DB_PORT = 0;
const LEVELER_DB_USER = "ohsung";
const LEVELER_DB_PASS = ""; // REDACTED: Supabase 비밀값으로 설정
const LEVELER_DB_NAME = "ohsung";

function todayKST(): string {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 3600000);
  return kst.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const date = url.searchParams.get("date") || todayKST();
  const commit = url.searchParams.get("commit") === "true";

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const result: Record<string, any> = { date, commit };
  let client: Client | null = null;

  try {
    const { data: logRows, error: logErr } = await supabase
      .from("dashboard_sync_log")
      .select("mjunp, mdate, dashboard_erp_id, company_name, product_name")
      .eq("mdate", date)
      .eq("seeded", false)
      .not("dashboard_erp_id", "is", null);
    if (logErr) throw new Error("dashboard_sync_log 조회 실패: " + logErr.message);
    result.logRowCount = (logRows || []).length;

    const mjunpList = [...new Set((logRows || []).map((r: any) => String(r.mjunp)))];
    const { data: detailRows, error: detailErr } = await supabase
      .from("greenp_joborder_detail")
      .select("joborder_no, work_type, unit_price, amount")
      .eq("joborder_date", date)
      .in("joborder_no", mjunpList);
    if (detailErr) throw new Error("greenp_joborder_detail 조회 실패: " + detailErr.message);

    const detailByJoborder = new Map<string, any[]>();
    for (const d of detailRows || []) {
      const arr = detailByJoborder.get(String(d.joborder_no)) || [];
      arr.push(d);
      detailByJoborder.set(String(d.joborder_no), arr);
    }

    const toUpdate: Array<{ id: number; mjunp: string; unit_price: number; amount: number; company_name: string | null; product_name: string | null }> = [];
    const ambiguous: string[] = [];
    const noPrice: string[] = [];
    const noMatch: string[] = [];

    for (const row of logRows || []) {
      const mjunp = String(row.mjunp);
      const candidates = detailByJoborder.get(mjunp) || [];
      if (candidates.length === 0) { noMatch.push(mjunp); continue; }
      if (candidates.length > 1) { ambiguous.push(mjunp); continue; }
      const d = candidates[0];
      if (d.unit_price == null && d.amount == null) { noPrice.push(mjunp); continue; }
      toUpdate.push({
        id: row.dashboard_erp_id,
        mjunp,
        unit_price: d.unit_price ?? 0,
        amount: d.amount ?? 0,
        company_name: row.company_name,
        product_name: row.product_name,
      });
    }

    result.matchedCount = toUpdate.length;
    result.ambiguousCount = ambiguous.length;
    result.ambiguous = ambiguous;
    result.noPriceYetCount = noPrice.length;
    result.noPriceYet = noPrice;
    result.noMatchCount = noMatch.length;
    result.noMatch = noMatch;
    result.plan = toUpdate;

    if (commit && toUpdate.length > 0) {
      client = await new Client().connect({
        hostname: LEVELER_DB_HOST,
        port: LEVELER_DB_PORT,
        username: LEVELER_DB_USER,
        password: LEVELER_DB_PASS,
        db: LEVELER_DB_NAME,
        timeout: 10000,
      });

      const updateResults: any[] = [];
      for (const u of toUpdate) {
        try {
          const res = await client.execute(
            `UPDATE erp_data SET unit_price = ?, amount = ? WHERE id = ?`,
            [u.unit_price, u.amount, u.id],
          );
          updateResults.push({ id: u.id, mjunp: u.mjunp, affectedRows: res.affectedRows ?? null, ok: true });
        } catch (e) {
          updateResults.push({ id: u.id, mjunp: u.mjunp, ok: false, error: String((e as Error)?.message || e) });
        }
      }
      result.updateResults = updateResults;
      result.updatedCount = updateResults.filter((r) => r.ok && (r.affectedRows ?? 0) > 0).length;
    }

    result.ok = true;
    return new Response(JSON.stringify(result, null, 1), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    result.ok = false;
    result.error = String((err as Error)?.message || err);
    return new Response(JSON.stringify(result, null, 1), { status: 500, headers: { "Content-Type": "application/json" } });
  } finally {
    if (client) {
      try { await client.close(); } catch (_e) { /* ignore */ }
    }
  }
});
