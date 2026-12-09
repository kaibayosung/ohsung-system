// ceo-overview-public Edge Function
// 대표님 통합조회 챗봇(Groq 테스트, 연구실)용 공개(무로그인) 실데이터 조회 엔드포인트.
// work-status-public과 같은 패턴: 서비스 롤로 조회해 이 자리에서 요약만 계산해 반환.
// verify_jwt: false — 링크만 있으면 로그인 없이 볼 수 있게 의도적으로 공개했습니다 (조회 전용, 쓰기 없음).
// 그린ERP 미러는 10분 주기 동기화라 응답에 generatedAt과 함께 "몇 분 전 기준"임을 프론트에서 밝혀야 합니다.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

function corsHeaders() {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
  };
}

function fmtWon(n: number) {
  return `${Math.round(n).toLocaleString("ko-KR")}원`;
}
function fmtTon(kg: number) {
  return `${Math.round(kg / 1000).toLocaleString("ko-KR")}톤`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const supabase = createClient(supabaseUrl!, serviceKey!);

    const unshippedQ = supabase
      .from("greenp_unshipped")
      .select("company_name, product_name, spec, original_weight, production_date");

    const receivablesQ = supabase
      .from("greenp_receivables")
      .select("company_name, amount")
      .order("amount", { ascending: false });

    const syncRunsQ = supabase
      .from("dashboard_sync_runs")
      .select("run_at, date, mode, header_count, new_count, skipped_count, committed_count, ok, error")
      .order("run_at", { ascending: false })
      .limit(5);

    const [unshippedRes, receivablesRes, syncRunsRes] = await Promise.all([
      unshippedQ, receivablesQ, syncRunsQ,
    ]);
    if (unshippedRes.error) throw new Error(unshippedRes.error.message);
    if (receivablesRes.error) throw new Error(receivablesRes.error.message);
    if (syncRunsRes.error) throw new Error(syncRunsRes.error.message);

    const unshippedRows = unshippedRes.data || [];
    const receivableRows = receivablesRes.data || [];
    const syncRuns = syncRunsRes.data || [];

    const unshippedTotalWeight = unshippedRows.reduce((a, r) => a + Number(r.original_weight || 0), 0);
    const receivablesTotal = receivableRows.reduce((a, r) => a + Number(r.amount || 0), 0);

    // 거래처별로 묶어서 상위 8곳만 (통째로 넘기면 토큰 낭비 + 챗봇이 나열만 하다 답을 놓침)
    const byCompanyUnshipped: Record<string, { count: number; weight: number }> = {};
    unshippedRows.forEach((r) => {
      const c = r.company_name || "미상";
      if (!byCompanyUnshipped[c]) byCompanyUnshipped[c] = { count: 0, weight: 0 };
      byCompanyUnshipped[c].count += 1;
      byCompanyUnshipped[c].weight += Number(r.original_weight || 0);
    });
    const unshippedByCompany = Object.entries(byCompanyUnshipped)
      .map(([company, v]) => ({ company, count: v.count, weightTon: fmtTon(v.weight) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const receivablesTop = receivableRows.slice(0, 8).map((r) => ({
      company: r.company_name,
      amount: fmtWon(Number(r.amount || 0)),
    }));

    const latestRun = syncRuns[0] || null;

    return new Response(
      JSON.stringify({
        ok: true,
        generatedAt: new Date().toISOString(),
        unshipped: {
          totalCount: unshippedRows.length,
          totalWeightTon: fmtTon(unshippedTotalWeight),
          byCompanyTop: unshippedByCompany,
        },
        receivables: {
          totalAmount: fmtWon(receivablesTotal),
          companyCount: receivableRows.length,
          top: receivablesTop,
        },
        dashboardSync: {
          latest: latestRun,
          recentRuns: syncRuns,
        },
      }),
      { headers: corsHeaders() },
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ ok: false, error: String((e as Error)?.message || e) }),
      { status: 500, headers: corsHeaders() },
    );
  }
});
