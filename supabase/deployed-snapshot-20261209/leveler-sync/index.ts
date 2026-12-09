// leveler-sync: 레벨러 시스템(FACTORY-HOST.invalid:0)의 MariaDB(ohsung DB > erp_data)를
// Supabase(leveler_jobs)로 미러링합니다.
//
// 왜 필요한가: 그린ERP의 작업지시서(greenp_joborders.joborder_date)는 최초 지시일자로 고정되지만,
// 현장에서는 "어제 못한 작업을 오늘 날짜로 바꿔서" 이 레벨러 대시보드에서 재작업하는 경우가 있고,
// 이 날짜 변경은 레벨러 시스템(erp_data.work_date)에만 반영되고 그린ERP에는 반영되지 않습니다.
// 그 결과 세퍼레이터 키오스크가 그린ERP 기준(joborder_date=오늘)으로만 조회하면 "오늘 슬리터2 작업 없음"으로
// 잘못 표시되는 문제가 있었습니다. 이 함수는 레벨러 대시보드가 실제로 보여주는 작업목록(erp_data)을
// 그대로 미러링해, 날짜 변경이 반영된 "진짜 오늘 해야 할 작업"을 세퍼레이터가 볼 수 있게 합니다.
//
// 자격증명은 사용자 요청으로 Secret이 아닌 코드에 직접 넣었습니다.
//
// 대상 테이블: leveler_jobs (source_id = erp_data.id 기준 upsert, 최근 N일 창 밖의 stale row는 삭제)
import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const LEVELER_DB_HOST = "FACTORY-HOST.invalid";
const LEVELER_DB_PORT = 0;
const LEVELER_DB_USER = "ohsung";
const LEVELER_DB_PASS = ""; // REDACTED: Supabase 비밀값으로 설정
const LEVELER_DB_NAME = "ohsung";

const WINDOW_DAYS = 3;

function todayKST(): string {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 3600000);
  return kst.toISOString().slice(0, 10);
}

function addDaysStr(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (_req) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const today = todayKST();
  const windowFrom = addDaysStr(today, -WINDOW_DAYS);
  const result: Record<string, unknown> = { today, windowFrom };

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

    const rows = (await client.query(
      `SELECT id, work_date, company_name, work_type, product_name, specification, length,
              original_weight, used_weight, unit_price, amount, process_rule, status,
              update_time, started_at
       FROM erp_data
       WHERE work_date >= ?
       ORDER BY id DESC`,
      [windowFrom],
    )) as Array<Record<string, unknown>>;

    const mapped = rows.map((r) => ({
      source_id: r.id,
      work_date: r.work_date,
      company_name: r.company_name,
      work_type: r.work_type,
      product_name: r.product_name,
      specification: r.specification,
      length: r.length,
      original_weight: r.original_weight,
      used_weight: r.used_weight,
      unit_price: r.unit_price,
      amount: r.amount,
      process_rule: r.process_rule,
      status: r.status,
      update_time: r.update_time,
      started_at: r.started_at,
      synced_at: new Date().toISOString(),
    }));

    if (mapped.length > 0) {
      const { error } = await supabase.from("leveler_jobs").upsert(mapped, { onConflict: "source_id" });
      if (error) throw new Error("leveler_jobs upsert 실패: " + error.message);
    }

    const fetchedIds = mapped.map((r) => r.source_id);
    const { data: existingInWindow } = await supabase
      .from("leveler_jobs")
      .select("source_id")
      .gte("work_date", windowFrom);
    const staleIds = (existingInWindow || [])
      .map((r: { source_id: number }) => r.source_id)
      .filter((id: number) => !fetchedIds.includes(id));
    if (staleIds.length > 0) {
      await supabase.from("leveler_jobs").delete().in("source_id", staleIds);
    }

    result.fetchedCount = mapped.length;
    result.staleRemoved = staleIds.length;
    result.ok = true;
    return new Response(JSON.stringify(result, null, 1), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    result.ok = false;
    result.error = String((err as Error)?.message || err);
    return new Response(JSON.stringify(result, null, 1), { status: 500, headers: { "Content-Type": "application/json" } });
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (_e) {
        // ignore
      }
    }
  }
});
