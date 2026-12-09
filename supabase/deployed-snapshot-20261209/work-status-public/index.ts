// work-status-public Edge Function
// 작업현황 대시보드3(public/work-status-3.html)용 공개(무로그인) 실데이터 조회 엔드포인트.
// leveler_jobs 테이블(레벨러 시스템 10분 미러)을 서비스 롤로 조회해 요약/라인별/상태별 집계를
// 이 자리에서 계산해 반환합니다. verify_jwt: false — 링크만 있으면 로그인 없이 대표님도 볼 수 있게
// 의도적으로 공개했습니다 (조회 전용, 쓰기 없음).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const LINES = [
  { key: "LEVELLING", label: "레벨링" },
  { key: "SLITING2", label: "슬리팅2" },
  { key: "SLITING", label: "슬리팅1" },
];
const HISTORY_DAYS = 7;
const WORKDAY_END = { h: 17, m: 40 }; // KST 17:40 — "오늘 완료 가능?" 예측 기준이자, 이 시각 이후(오늘)/과거 날짜는 그린ERP 확정 데이터로 전환하는 마감 기준
const OUTLIER_CAP = 1000000; // 단일 행 금액이 이 값을 넘으면 데이터 오류로 보고 집계에서 제외 (실사례: 정상 64.8만원 건이 3,396만원으로 튀 오류 확인됨)

function normType(t) {
  return t === "LEVELING" ? "LEVELLING" : t;
}
function todayKST() {
  const now = new Date();
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
}
function nowKST() {
  const now = new Date();
  return new Date(now.getTime() + 9 * 3600000);
}
function addDaysISO(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function fmtWon(n) {
  return `${Math.round(n).toLocaleString("ko-KR")}원`;
}
function fmtTon(kg) {
  return `${Math.round(kg / 1000).toLocaleString("ko-KR")}톤`;
}
function fmtDuration(mins) {
  if (mins == null) return null;
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h <= 0 ? `${m}분` : `${h}시간 ${m}분`;
}
function corsHeaders() {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  try {
    const url = new URL(req.url);
    const date = url.searchParams.get("date") || todayKST();
    const isToday = date === todayKST();

    // 마감 여부: 과거 날짜는 무조건 마감, 오늘은 17:40 KST 이후면 마감으로 취급
    const nowForClose = nowKST();
    const closeMs = new Date(Date.UTC(
      nowForClose.getUTCFullYear(), nowForClose.getUTCMonth(), nowForClose.getUTCDate(),
      WORKDAY_END.h, WORKDAY_END.m,
    )).getTime();
    const isClosed = !isToday || nowForClose.getTime() >= closeMs;

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const supabase = createClient(supabaseUrl, serviceKey);

    const rowsQ = supabase
      .from("leveler_jobs")
      .select("source_id, company_name, product_name, specification, original_weight, amount, work_type, status, started_at, update_time")
      .eq("work_date", date)
      .order("source_id", { ascending: true });

    const sinceDate = addDaysISO(date, -HISTORY_DAYS);
    const historyQ = supabase
      .from("leveler_jobs")
      .select("work_type, started_at, update_time")
      .eq("status", "완료")
      .not("started_at", "is", null)
      .gte("work_date", sinceDate)
      .lte("work_date", date);

    // 마감 이후(오늘) 또는 과거 날짜 조회 시에만 필요한 그린ERP 확정 데이터
    const holidayQ = supabase.from("kr_holidays").select("name").eq("holiday_date", date).maybeSingle();
    const gpQ = isClosed
      ? supabase.from("greenp_production").select("work_type, amount").eq("slip_date", date).in("work_type", LINES.map((l) => l.key))
      : Promise.resolve({ data: [], error: null });
    const joQ = isClosed
      ? supabase.from("greenp_joborder_detail").select("work_type, amount").eq("joborder_date", date).in("work_type", LINES.map((l) => l.key))
      : Promise.resolve({ data: [], error: null });

    const [rowsRes, historyRes, holidayRes, gpRes, joRes] = await Promise.all([rowsQ, historyQ, holidayQ, gpQ, joQ]);
    if (rowsRes.error) throw new Error(rowsRes.error.message);
    if (historyRes.error) throw new Error(historyRes.error.message);
    if (holidayRes.error) throw new Error(holidayRes.error.message);
    if (gpRes.error) throw new Error(gpRes.error.message);
    if (joRes.error) throw new Error(joRes.error.message);
    const rows = rowsRes.data || [];
    const history = historyRes.data || [];
    const isHoliday = !!holidayRes.data;
    const holidayName = holidayRes.data ? holidayRes.data.name : null;

    // 라인별 그린ERP 집계 (마감 이후에만 사용) — 이상치(OUTLIER_CAP 초과 단일 행)는 제외
    const gpByLine = {};
    const joByLine = {};
    LINES.forEach((l) => { gpByLine[l.key] = { cnt: 0, amt: 0 }; joByLine[l.key] = { cnt: 0, amt: 0 }; });
    (gpRes.data || []).forEach((r) => {
      const amt = Number(r.amount || 0);
      if (amt > OUTLIER_CAP || !gpByLine[r.work_type]) return;
      gpByLine[r.work_type].cnt += 1;
      gpByLine[r.work_type].amt += amt;
    });
    (joRes.data || []).forEach((r) => {
      const amt = Number(r.amount || 0);
      if (amt > OUTLIER_CAP || !joByLine[r.work_type]) return;
      joByLine[r.work_type].cnt += 1;
      joByLine[r.work_type].amt += amt;
    });

    // 라인별 평균 소요시간 (최근 HISTORY_DAYS일 완료건, 표본 2건 미만이면 null)
    const buckets = {};
    LINES.forEach((l) => { buckets[l.key] = []; });
    history.forEach((r) => {
      const key = normType(r.work_type);
      if (!buckets[key] || !r.started_at || !r.update_time) return;
      const mins = (new Date(r.update_time).getTime() - new Date(r.started_at).getTime()) / 60000;
      if (mins > 0 && mins < 8 * 60) buckets[key].push(mins);
    });
    const avgDurationMinByLine = {};
    LINES.forEach((l) => {
      const arr = buckets[l.key];
      avgDurationMinByLine[l.key] = arr.length >= 2 ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
    });

    // 라인별 집계
    const byLine = {};
    LINES.forEach((l) => {
      byLine[l.key] = { rows: [], amount: 0, tons: 0, doneAmount: 0, doneCount: 0, remaining: 0 };
    });
    rows.forEach((r) => {
      const key = normType(r.work_type);
      if (!byLine[key]) return;
      const amt = Number(r.amount || 0);
      byLine[key].rows.push(r);
      byLine[key].amount += amt;
      byLine[key].tons += Number(r.original_weight || 0);
      if (r.status === "완료") { byLine[key].doneCount += 1; byLine[key].doneAmount += amt; }
      if (r.status !== "완료") byLine[key].remaining += 1;
    });

    const now = nowKST();
    const endMs = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), WORKDAY_END.h, WORKDAY_END.m)).getTime();
    function feasibility(lineKey) {
      const avgMin = avgDurationMinByLine[lineKey];
      const remaining = byLine[lineKey].remaining;
      if (avgMin == null) return { enough: false };
      if (remaining === 0) return { enough: true, level: "가능" };
      const remainingMin = avgMin * remaining;
      const eta = now.getTime() + remainingMin * 60000;
      const marginMin = (endMs - eta) / 60000;
      const level = marginMin >= 30 ? "가능" : marginMin >= -30 ? "빠듯함" : "어려움";
      return { enough: true, level };
    }

    function raw(r) {
      return { c: r.company_name, s: r.specification || "-", kg: Number(r.original_weight || 0), amt: Number(r.amount || 0) };
    }

    const lines = LINES.map((l, i) => {
      const s = byLine[l.key];

      if (isClosed) {
        // 마감 이후(오늘) 또는 과거 날짜: 미완료 개념 없이, 총발주=완료=greenp_production(일계표) 합계로 그대로 쓸.
        // greenp_joborder_detail은 집계에는 쓰지 않고, "지시조차 없었는지"를 판단해 동기화 공백을 구분하는 용도로만 사용.
        const gp = gpByLine[l.key];
        const jo = joByLine[l.key];
        const doneCount = gp.cnt;
        const doneAmount = gp.amt;
        const totalCount = doneCount;
        const totalAmount = doneAmount;
        const pctNum = doneAmount > 0 ? 100 : 0;
        const empty = doneCount === 0 && jo.cnt === 0;
        const needsSyncCheck = !isHoliday && !empty && doneCount === 0 && jo.amt > 0;

        let status;
        if (isHoliday) status = `휴무일 (${holidayName})`;
        else if (empty) status = "해당 날짜 작업 없음";
        else if (needsSyncCheck) status = "동기화 확인 필요";
        else status = `작업 종료 · 완료 ${doneCount}건`;

        return {
          meta: i,
          status,
          avgLabel: isHoliday ? "" : needsSyncCheck ? "그린ERP 동기화 대기 중" : "그린ERP 일계표 기준",
          doneCount,
          doneAmount: fmtWon(doneAmount),
          totalAmount: fmtWon(totalAmount),
          pct: `${pctNum.toFixed(1)}%`,
          remainCount: 0,
          remainAmountStr: "0원",
          empty,
          done: s.rows.filter((r) => r.status === "완료").map(raw),
          run: [],
          plan: [],
        };
      }

      // 마감 전(오늘): 기존 leveler_jobs(작업지시) 기준
      const empty = s.rows.length === 0;
      const totalAmount = s.amount;
      const doneAmount = s.doneAmount;
      const pctNum = totalAmount > 0 ? (doneAmount / totalAmount) * 100 : 0;
      const remainCount = s.rows.length - s.doneCount;
      const avgMin = avgDurationMinByLine[l.key];
      const feas = feasibility(l.key);
      const status = empty ? "해당 날짜 작업 없음" : (feas.enough ? `오늘 완료 ${feas.level}` : "예측불가 (표본부족)");

      return {
        meta: i,
        status,
        avgLabel: avgMin != null ? `건당 평균 ${fmtDuration(avgMin)}` : "평균 소요시간 데이터 부족",
        doneCount: s.doneCount,
        doneAmount: fmtWon(doneAmount),
        totalAmount: fmtWon(totalAmount),
        pct: `${pctNum.toFixed(1)}%`,
        remainCount,
        remainAmountStr: fmtWon(totalAmount - doneAmount),
        empty,
        done: s.rows.filter((r) => r.status === "완료").map(raw),
        run: s.rows.filter((r) => r.status === "진행중").map(raw),
        plan: s.rows.filter((r) => r.status !== "완료" && r.status !== "진행중").map(raw),
      };
    });

    // 상단 총계(summary): 마감 이후/과거는 라인별 그린ERP 집계를 그대로 합산, 마감 전(오늘)은 기존 leveler_jobs 합산
    // 톤수는 greenp_* 테이블에 중량 컴럼이 없어 leveler_jobs 기준(참고치)을 그대로 사용합니다.
    const totalAllTon = rows.reduce((a, r) => a + Number(r.original_weight || 0), 0);
    const doneRowsForTon = rows.filter((r) => r.status === "완료");
    const totalDoneTon = doneRowsForTon.reduce((a, r) => a + Number(r.original_weight || 0), 0);
    const totalRemainTon = totalAllTon - totalDoneTon;

    let totalAll, totalDone, totalCountAll, doneCountAll;
    if (isClosed) {
      // 미완료 없음: 총발주 = 완료 = greenp_production(일계표) 합계
      totalDone = LINES.reduce((a, l) => a + gpByLine[l.key].amt, 0);
      totalAll = totalDone;
      doneCountAll = LINES.reduce((a, l) => a + gpByLine[l.key].cnt, 0);
      totalCountAll = doneCountAll;
    } else {
      totalAll = rows.reduce((a, r) => a + Number(r.amount || 0), 0);
      totalDone = rows.filter((r) => r.status === "완료").reduce((a, r) => a + Number(r.amount || 0), 0);
      totalCountAll = rows.length;
      doneCountAll = rows.filter((r) => r.status === "완료").length;
    }
    const totalRemain = Math.max(0, totalAll - totalDone);
    const ringPct = totalAll > 0 ? (totalDone / totalAll) * 100 : 0;

    const summary = {
      totalCount: totalCountAll,
      totalAmount: fmtWon(totalAll),
      totalTon: fmtTon(totalAllTon),
      doneCount: doneCountAll,
      donePct: `${ringPct.toFixed(1)}%`,
      doneAmount: fmtWon(totalDone),
      doneTon: fmtTon(totalDoneTon),
      remainCount: totalCountAll - doneCountAll,
      remainAmount: fmtWon(totalRemain),
      remainTon: fmtTon(totalRemainTon),
      ringPct: Math.round(ringPct),
    };

    return new Response(
      JSON.stringify({
        ok: true, date, is_today: isToday, is_closed: isClosed,
        is_holiday: isHoliday, holiday_name: holidayName,
        summary, lines,
      }),
      { headers: corsHeaders() },
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ ok: false, error: String(e && e.message || e) }),
      { status: 500, headers: corsHeaders() },
    );
  }
});
