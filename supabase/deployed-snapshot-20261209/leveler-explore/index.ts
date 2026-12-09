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

function pickLengthBucket(maxLen: number) {
  if (!maxLen || maxLen <= 0) return 5;
  if (maxLen <= 60) return 2;
  if (maxLen <= 150) return 5;
  if (maxLen <= 400) return 10;
  return 20;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  const table = url.searchParams.get("table");
  const sql = url.searchParams.get("sql");
  const coilId = url.searchParams.get("coil_id");
  const workDate = url.searchParams.get("work_date");
  const recommendFor = url.searchParams.get("recommend_for");
  const durationFor = url.searchParams.get("duration_for");
  const levelingDate = url.searchParams.get("leveling_date");
  const levelingWorkOrders = url.searchParams.get("leveling_work_orders");
  const levelingCoilId = url.searchParams.get("leveling_coil_id");
  const levelingWorkDate = url.searchParams.get("leveling_work_date");
  const levelingRhythm = url.searchParams.get("leveling_rhythm");
  const levelingStrokeOverview = url.searchParams.get("leveling_stroke_overview");
  const levelingStrokeDetail = url.searchParams.get("leveling_stroke_detail");
  const boxIdx = url.searchParams.get("box_idx");
  // --- 레벨링 길이별 프로파일 모드 (report/length-guide 용) ---
  const lengthProfileCoilId = url.searchParams.get("leveling_length_profile");
  const bucketMParam = url.searchParams.get("bucket_m");
  // --- 레벨링 박스별 매수(시트 수) 모드: MOVELENSV 리셋 검출을 BOXIDX별로 집계해 불량/누락 대조용 ---
  const boxSheetsCoilId = url.searchParams.get("leveling_box_sheets");
  // --- Slitter2 mobile monitor: date list / coil detail / length-scrub PLC lookup ---
  const slitterWorkDate = url.searchParams.get("slitter_work_date");
  const slitterCoilId = url.searchParams.get("slitter_coil_id");
  const plcAtLengthCoilId = url.searchParams.get("plc_at_length_coil_id");
  const plcAtLengthValue = url.searchParams.get("length");
  // --- Slitter1/2 line swap tool: date list of 준비(ready) orders across both lines ---
  const slitterSwapListDate = url.searchParams.get("slitter_swap_list");
  // --- 작업 확인(거래처별 검색) 도구: 거래처명으로 레벨링+슬리터1+슬리터2 전체 코일 검색 ---
  const companySearch = url.searchParams.get("company_search");

  let client: Client | null = null;
  try {
    client = await new Client().connect({
      hostname: LEVELER_DB_HOST,
      port: LEVELER_DB_PORT,
      username: LEVELER_DB_USER,
      password: LEVELER_DB_PASS,
      db: LEVELER_DB_NAME,
      timeout: 15000,
    });

    if (companySearch) {
      const rows = await client.query(
        `SELECT id, product_name, company_name, work_type, specification, original_weight,
                status, work_date, process_rule, update_time
         FROM erp_data
         WHERE company_name LIKE CONCAT('%', ?, '%')
         ORDER BY work_date DESC, update_time DESC
         LIMIT 150`,
        [companySearch],
      );

      const productNames = [...new Set((rows as Array<{ product_name: string }>).map((r) => r.product_name).filter(Boolean))];
      let shippedSet = new Set<string>();
      if (productNames.length > 0) {
        try {
          const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
          const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
          const supabase = createClient(supabaseUrl, serviceKey);
          const { data: shippedRows, error: shippedErr } = await supabase
            .from("greenp_outbound")
            .select("product_name")
            .in("product_name", productNames);
          if (!shippedErr && shippedRows) {
            shippedSet = new Set(shippedRows.map((r: { product_name: string }) => r.product_name));
          }
        } catch (_e) {
          // 출고 대조 실패 시에도 조회 자체는 계속 동작해야 하므로 조용히 건너뜁니다(출고 필터만 미적용).
        }
      }

      const filteredRows = (rows as Array<Record<string, unknown>>).filter((r) => !shippedSet.has(String(r.product_name)));
      return jsonResponse({
        ok: true,
        company_search: companySearch,
        rowCount: filteredRows.length,
        rows: filteredRows,
        shippedExcludedCount: rows.length - filteredRows.length,
      });
    }

    if (slitterWorkDate) {
      const rows = await client.query(
        `SELECT product_name, company_name, specification, length, original_weight, used_weight,
                process_rule, status, work_date, started_at, update_time
         FROM erp_data
         WHERE work_type = 'SLITING2' AND work_date = ?
         ORDER BY update_time DESC LIMIT 100`,
        [slitterWorkDate],
      );
      return jsonResponse({ ok: true, work_date: slitterWorkDate, rowCount: rows.length, rows });
    }

    if (slitterCoilId) {
      const erpRows = await client.query(
        `SELECT product_name, company_name, work_type, specification, length, original_weight, used_weight,
                process_rule, status, work_date, started_at, update_time
         FROM erp_data WHERE product_name = ? AND work_type = 'SLITING2' ORDER BY update_time DESC LIMIT 1`,
        [slitterCoilId],
      );
      const erp = erpRows[0] || null;
      if (!erp) {
        return jsonResponse({ ok: false, coil_id: slitterCoilId, error: "해당 코일의 SLITING2 작업지시서를 찾을 수 없습니다." }, 404);
      }

      const summaryRows = await client.query(
        `SELECT COUNT(*) cnt, MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts,
                ROUND(AVG(CASE WHEN RUN=1 THEN LINE_SPEED_VALUE END),1) avg_speed,
                ROUND(MAX(LINE_SPEED_VALUE),1) max_speed,
                ROUND(MAX(LENGTH),1) max_length
         FROM plc_data WHERE COIL_ID = ?`,
        [slitterCoilId],
      );
      const summary = summaryRows[0] || null;

      return jsonResponse({
        ok: true,
        coil_id: slitterCoilId,
        erp,
        summary,
        has_plc: !!(summary && summary.cnt && Number(summary.cnt) > 0),
      });
    }

    if (plcAtLengthCoilId && plcAtLengthValue !== null) {
      const targetLength = Number(plcAtLengthValue);
      if (!Number.isFinite(targetLength)) {
        return jsonResponse({ ok: false, error: "length 파라미터는 숫자여야 합니다." }, 400);
      }
      const rows = await client.query(
        `SELECT TIMESTAMP, LENGTH, LINE_SPEED_VALUE, TENSION1, TENSION2, TENSION3, TENSION4, RUN
         FROM plc_data WHERE COIL_ID = ?
         ORDER BY ABS(LENGTH - ?) ASC LIMIT 1`,
        [plcAtLengthCoilId, targetLength],
      );
      const nearest = rows[0] || null;
      if (!nearest) {
        return jsonResponse({ ok: false, coil_id: plcAtLengthCoilId, target_length: targetLength, error: "이 코일에 대한 PLC 실측 기록이 없습니다." }, 404);
      }
      return jsonResponse({ ok: true, coil_id: plcAtLengthCoilId, target_length: targetLength, nearest });
    }

    if (slitterSwapListDate) {
      const rows = await client.query(
        `SELECT id, product_name, company_name, specification, original_weight, work_type, status, work_date, update_time
         FROM erp_data
         WHERE work_date = ? AND work_type IN ('SLITING','SLITING2') AND status = '준비'
         ORDER BY update_time DESC LIMIT 200`,
        [slitterSwapListDate],
      );
      return jsonResponse({ ok: true, work_date: slitterSwapListDate, rowCount: rows.length, rows });
    }

    if (levelingDate) {
      const rows = await client.query(
        `SELECT e.product_name, e.company_name, e.specification, e.original_weight, e.status, e.update_time,
                e.amount, e.unit_price
         FROM erp_data e
         WHERE e.work_type = 'LEVELLING' AND e.work_date = ?
           AND EXISTS (
             SELECT 1 FROM LEVELING_DATA l
             WHERE l.COIL_ID = e.product_name AND DATE(l.TIMESTAMP) = e.work_date
               AND l.COIL_ID NOT IN ('0000000000', '111111111111')
               AND LENGTH(l.COIL_ID) >= 5
           )
         ORDER BY e.update_time DESC LIMIT 100`,
        [levelingDate],
      );
      return jsonResponse({ ok: true, work_date: levelingDate, rowCount: rows.length, rows });
    }

    if (levelingWorkOrders) {
      // 코일 선택 화면(작업 시작 "전") 용 — leveling_date 모드는 LEVELING_DATA에 PLC 로그가 이미 쌓인
      // 코일만 보여주므로, 아직 레벨러가 돌기 전인 "오늘자 작업지시서 전체"를 보여줘야 하는 선택 화면에는
      // 맞지 않습니다. 이 모드는 EXISTS(LEVELING_DATA) 조건 없이 그날 LEVELLING 작업지시서를 그대로 돌려줍니다.
      const rows = await client.query(
        `SELECT id, product_name, company_name, specification, original_weight, status, work_date,
                started_at, update_time, process_rule
         FROM erp_data
         WHERE work_type = 'LEVELLING' AND work_date = ?
         ORDER BY update_time DESC LIMIT 100`,
        [levelingWorkOrders],
      );
      return jsonResponse({ ok: true, work_date: levelingWorkOrders, rowCount: rows.length, rows });
    }

    if (levelingCoilId && levelingWorkDate) {
      const erpRows = await client.query(
        `SELECT company_name, work_type, specification, original_weight, used_weight, status, work_date, started_at, update_time
         FROM erp_data WHERE product_name = ? AND work_date = ? ORDER BY update_time DESC LIMIT 1`,
        [levelingCoilId, levelingWorkDate],
      );
      const erp = erpRows[0] || null;
      if (!erp) {
        return jsonResponse({ ok: false, coil_id: levelingCoilId, error: "해당 날짜에 이 코일의 ERP 작업지시서를 찾을 수 없습니다." }, 404);
      }

      const overallRows = await client.query(
        `SELECT COUNT(*) cnt,
                SUM(CASE WHEN RUN=1 THEN 1 ELSE 0 END) run_cnt,
                MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts,
                ROUND(AVG(CASE WHEN CYCLETM > 0 THEN CYCLETM END), 2) avg_cycle,
                ROUND(AVG(ABS(CUTLENCORR)), 3) avg_corr,
                ROUND(AVG(CASE WHEN INVERTERSPEEDPER > 0 THEN INVERTERSPEEDPER END), 1) avg_load,
                ROUND(AVG(CUTLENSET), 1) avg_cutlen,
                ROUND(AVG(ACCTM), 1) avg_acc,
                ROUND(AVG(DECTM), 1) avg_dec
         FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ?`,
        [levelingCoilId, levelingWorkDate],
      );
      const overall = overallRows[0] || null;
      if (!overall || !overall.cnt || Number(overall.cnt) === 0) {
        return jsonResponse({ ok: false, coil_id: levelingCoilId, erp, error: "이 코일에 대한 레벨링 PLC 실측 기록이 없습니다." }, 404);
      }

      const boxRows = await client.query(
        `SELECT BOXIDX,
                COUNT(*) cnt,
                MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts,
                ROUND(AVG(CASE WHEN CYCLETM > 0 THEN CYCLETM END), 2) avg_cycle,
                ROUND(AVG(ABS(CUTLENCORR)), 3) avg_corr,
                ROUND(AVG(CASE WHEN INVERTERSPEEDPER > 0 THEN INVERTERSPEEDPER END), 1) avg_load
         FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? AND BOXIDX IS NOT NULL
         GROUP BY BOXIDX ORDER BY BOXIDX`,
        [levelingCoilId, levelingWorkDate],
      );

      function estimateSheets(startTs: string, endTs: string, avgCycle: number | null) {
        if (!startTs || !endTs || !avgCycle || avgCycle <= 0) return null;
        const seconds = (new Date(endTs).getTime() - new Date(startTs).getTime()) / 1000;
        if (seconds <= 0) return null;
        return Math.round(seconds / avgCycle);
      }

      const overallEstimatedSheets = estimateSheets(overall.start_ts, overall.end_ts, overall.avg_cycle ? Number(overall.avg_cycle) : null);
      const boxes = (boxRows as Array<Record<string, unknown>>).map((b) => ({
        box_idx: b.BOXIDX,
        cnt: b.cnt,
        start_ts: b.start_ts,
        end_ts: b.end_ts,
        avg_cycle: b.avg_cycle,
        avg_corr: b.avg_corr,
        avg_load: b.avg_load,
        estimated_sheets: estimateSheets(String(b.start_ts), String(b.end_ts), b.avg_cycle ? Number(b.avg_cycle) : null),
      }));

      return jsonResponse({
        ok: true,
        coil_id: levelingCoilId,
        work_date: levelingWorkDate,
        erp,
        overall: { ...overall, estimated_sheets: overallEstimatedSheets },
        boxes,
        note: "estimated_sheets는 실측 카운터가 아니라 (구간 소요시간 / 평균 사이클타임)으로 추정한 값입니다.",
      });
    }

    if (lengthProfileCoilId && levelingWorkDate) {
      const rows = await client.query(
        `SELECT TIMESTAMP, MOVELENSV, CUTLENSET, CUTLENCORR, ACCTM, DECTM, SLOWLENSET, SPEEDSET,
                INVERTERSPEEDCOEFF, INVERTERSPEEDPER, CYCLETM, RUN, BOXIDX
         FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? ORDER BY TIMESTAMP ASC`,
        [lengthProfileCoilId, levelingWorkDate],
      );
      const rowArr = rows as Array<Record<string, unknown>>;
      if (!rowArr || rowArr.length === 0) {
        return jsonResponse({ ok: false, coil_id: lengthProfileCoilId, error: "이 코일에 대한 레벨링 PLC 실측 기록이 없습니다." }, 404);
      }

      let prevMove: number | null = null;
      let cumBase = 0;
      let sheetIdx = 0;
      let lastCutlen = 0;
      const withCumLen = rowArr.map((r) => {
        const move = Number(r.MOVELENSV) || 0;
        const cutlen = Number(r.CUTLENSET) || 0;
        if (prevMove !== null && move < prevMove - 100) {
          cumBase += lastCutlen;
          sheetIdx += 1;
        }
        lastCutlen = cutlen;
        prevMove = move;
        const cumLength = cumBase + move;
        return { ...r, sheet_idx: sheetIdx, cum_length: cumLength };
      });

      const totalLength = withCumLen.length ? Number(withCumLen[withCumLen.length - 1].cum_length) : 0;
      const totalSheetsEst = sheetIdx + 1;

      function detectTransitions(field: "CUTLENSET" | "SPEEDSET") {
        const out: Array<{ from: number; to: number; at: string; cum_length_m: number }> = [];
        let last: number | null = null;
        for (const r of withCumLen) {
          const v = Number(r[field]) || 0;
          if (last !== null && v !== last) {
            out.push({ from: last, to: v, at: String(r.TIMESTAMP), cum_length_m: Math.round((Number(r.cum_length) / 1000) * 10) / 10 });
          }
          last = v;
        }
        return out;
      }
      const cutlenTransitions = detectTransitions("CUTLENSET");
      const speedsetTransitions = detectTransitions("SPEEDSET");

      const bucketCountTarget = 12;
      const bucketM = bucketMParam && Number(bucketMParam) > 0
        ? Number(bucketMParam)
        : Math.max(10, Math.ceil((totalLength / bucketCountTarget) / 10) * 10);

      type BucketAcc = {
        n: number; cutlen: number; cutcorr: number; acc: number; dec: number; slow: number;
        speed: number; coeff: number; load: number; cycleSum: number; cycleN: number;
        minLen: number; maxLen: number; minTs: string; maxTs: string;
      };
      const buckets = new Map<number, BucketAcc>();

      for (const r of withCumLen) {
        const cumLen = Number(r.cum_length);
        const bIdx = Math.floor(cumLen / bucketM);
        let b = buckets.get(bIdx);
        if (!b) {
          b = {
            n: 0, cutlen: 0, cutcorr: 0, acc: 0, dec: 0, slow: 0, speed: 0, coeff: 0, load: 0,
            cycleSum: 0, cycleN: 0, minLen: cumLen, maxLen: cumLen,
            minTs: String(r.TIMESTAMP), maxTs: String(r.TIMESTAMP),
          };
          buckets.set(bIdx, b);
        }
        b.n += 1;
        b.cutlen += Number(r.CUTLENSET) || 0;
        b.cutcorr += Number(r.CUTLENCORR) || 0;
        b.acc += Number(r.ACCTM) || 0;
        b.dec += Number(r.DECTM) || 0;
        b.slow += Number(r.SLOWLENSET) || 0;
        b.speed += Number(r.SPEEDSET) || 0;
        b.coeff += Number(r.INVERTERSPEEDCOEFF) || 0;
        b.load += Number(r.INVERTERSPEEDPER) || 0;
        const cyc = Number(r.CYCLETM) || 0;
        if (cyc > 0) { b.cycleSum += cyc; b.cycleN += 1; }
        if (cumLen < b.minLen) { b.minLen = cumLen; b.minTs = String(r.TIMESTAMP); }
        if (cumLen > b.maxLen) { b.maxLen = cumLen; b.maxTs = String(r.TIMESTAMP); }
      }

      const bucketRows = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([idx, b]) => ({
        bucket_idx: idx,
        len_from: Math.round(idx * bucketM),
        len_to: Math.round((idx + 1) * bucketM),
        n: b.n,
        avg_cutlenset: Math.round((b.cutlen / b.n) * 10) / 10,
        avg_cutlencorr: Math.round((b.cutcorr / b.n) * 1000) / 1000,
        avg_acctm: Math.round((b.acc / b.n) * 10) / 10,
        avg_dectm: Math.round((b.dec / b.n) * 10) / 10,
        avg_slowlenset: Math.round((b.slow / b.n) * 10) / 10,
        avg_speedset: Math.round((b.speed / b.n) * 10) / 10,
        avg_coeff: Math.round((b.coeff / b.n) * 10) / 10,
        avg_load_pct: Math.round((b.load / b.n) * 10) / 10,
        avg_cycletm: b.cycleN > 0 ? Math.round((b.cycleSum / b.cycleN) * 100) / 100 : null,
        t_start: b.minTs,
        t_end: b.maxTs,
      }));

      return jsonResponse({
        ok: true,
        coil_id: lengthProfileCoilId,
        work_date: levelingWorkDate,
        total_length_m: Math.round(totalLength * 10) / 10,
        total_sheets_est: totalSheetsEst,
        bucket_m: bucketM,
        buckets: bucketRows,
        cutlen_transitions: cutlenTransitions,
        speedset_transitions: speedsetTransitions,
        note: "누적길이(cum_length)는 실측 카운터가 아니라 MOVELENSV 리셋 검출 + 시트별 CUTLENSET 누적으로 역산한 추정값입니다.",
      });
    }

    if (boxSheetsCoilId && levelingWorkDate) {
      const rows = await client.query(
        `SELECT TIMESTAMP, MOVELENSV, CUTLENSET, BOXIDX
         FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? ORDER BY TIMESTAMP ASC`,
        [boxSheetsCoilId, levelingWorkDate],
      );
      const rowArr = rows as Array<Record<string, unknown>>;
      if (!rowArr || rowArr.length === 0) {
        return jsonResponse({ ok: false, coil_id: boxSheetsCoilId, error: "이 코일에 대한 레벨링 PLC 실측 기록이 없습니다." }, 404);
      }

      let prevMove: number | null = null;
      let sheetIdx = 0;
      let lastCutlen = 0;
      let lastBox: unknown = null;
      const sheetsByBox = new Map<string, number>();
      const sheetEvents: Array<{ at: string; box: unknown; sheet_idx: number }> = [];

      for (const r of rowArr) {
        const move = Number(r.MOVELENSV) || 0;
        const cutlen = Number(r.CUTLENSET) || 0;
        const box = r.BOXIDX;
        if (prevMove !== null && move < prevMove - 100) {
          sheetIdx += 1;
          const boxKey = String(box);
          sheetsByBox.set(boxKey, (sheetsByBox.get(boxKey) || 0) + 1);
          sheetEvents.push({ at: String(r.TIMESTAMP), box, sheet_idx: sheetIdx });
        }
        lastCutlen = cutlen;
        prevMove = move;
        lastBox = box;
      }
      sheetIdx += 1;
      const lastBoxKey = String(lastBox);
      sheetsByBox.set(lastBoxKey, (sheetsByBox.get(lastBoxKey) || 0) + 1);

      const boxSheetRows = [...sheetsByBox.entries()]
        .sort((a, b) => (a[0] > b[0] ? 1 : -1))
        .map(([box, cnt]) => ({ box_idx: box, plc_sheet_count: cnt }));

      return jsonResponse({
        ok: true,
        coil_id: boxSheetsCoilId,
        work_date: levelingWorkDate,
        total_sheets_est: sheetIdx,
        box_sheet_counts: boxSheetRows,
        note: "plc_sheet_count는 MOVELENSV 리셋 검출 기준 추정 매수이며, 각 리셋 시점의 BOXIDX 값으로 귀속했습니다. 박스 경계 부근 리셋은 귀속이 ±1 오차일 수 있습니다.",
      });
    }

    if (levelingRhythm && levelingWorkDate) {
      const rangeRows = await client.query(
        `SELECT MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ?`,
        [levelingRhythm, levelingWorkDate],
      );
      const range = rangeRows[0] || null;
      if (!range || !range.start_ts) {
        return jsonResponse({ ok: false, coil_id: levelingRhythm, error: "이 코일에 대한 레벨링 PLC 실측 기록이 없습니다." }, 404);
      }
      const spanSec = (new Date(range.end_ts).getTime() - new Date(range.start_ts).getTime()) / 1000;
      const bucketSec = spanSec <= 1800 ? 60 : spanSec <= 7200 ? 120 : spanSec <= 14400 ? 300 : 600;

      const points = await client.query(
        `SELECT DATE_FORMAT(MIN(TIMESTAMP), '%H:%i') AS t, BOXIDX AS box_idx,
                ROUND(AVG(INVERTERSPEEDPER), 1) avg_load,
                ROUND(AVG(CASE WHEN CYCLETM > 0 THEN CYCLETM END), 2) avg_cycle,
                COUNT(*) cnt
         FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? AND RUN = 1
         GROUP BY FLOOR(UNIX_TIMESTAMP(TIMESTAMP) / ?)
         ORDER BY MIN(TIMESTAMP) ASC`,
        [levelingRhythm, levelingWorkDate, bucketSec],
      );

      const flaggedFlatSegments: Array<{ from_t: string; to_t: string; len: number }> = [];
      let runKey: string | null = null;
      let runStartIdx = 0;
      (points as Array<Record<string, unknown>>).forEach((p, i) => {
        const key = `${p.avg_load}|${p.avg_cycle}`;
        if (key !== runKey) {
          const prevLen = i - runStartIdx;
          if (runKey !== null && prevLen >= 4) {
            flaggedFlatSegments.push({
              from_t: String((points as Array<Record<string, unknown>>)[runStartIdx].t),
              to_t: String((points as Array<Record<string, unknown>>)[i - 1].t),
              len: prevLen,
            });
          }
          runKey = key;
          runStartIdx = i;
        }
      });
      const lastLen = (points as Array<unknown>).length - runStartIdx;
      if (runKey !== null && lastLen >= 4) {
        flaggedFlatSegments.push({
          from_t: String((points as Array<Record<string, unknown>>)[runStartIdx].t),
          to_t: String((points as Array<Record<string, unknown>>)[(points as Array<unknown>).length - 1].t),
          len: lastLen,
        });
      }

      return jsonResponse({
        ok: true,
        coil_id: levelingRhythm,
        work_date: levelingWorkDate,
        bucket_sec: bucketSec,
        points,
        flagged_flat_segments: flaggedFlatSegments,
      });
    }

    if (levelingStrokeOverview) {
      const workDateParam = levelingStrokeOverview;
      const coilRows = await client.query(
        `SELECT e.product_name, e.company_name, e.specification, e.status, e.update_time
         FROM erp_data e
         WHERE e.work_type = 'LEVELLING' AND e.work_date = ?
           AND EXISTS (
             SELECT 1 FROM LEVELING_DATA l
             WHERE l.COIL_ID = e.product_name AND DATE(l.TIMESTAMP) = e.work_date
               AND l.COIL_ID NOT IN ('0000000000', '111111111111')
               AND LENGTH(l.COIL_ID) >= 5
           )
         ORDER BY e.update_time DESC LIMIT 100`,
        [workDateParam],
      );
      const coilIds: string[] = (coilRows as Array<{ product_name: string }>).map((r) => r.product_name).filter(Boolean);

      if (coilIds.length === 0) {
        return jsonResponse({ ok: true, work_date: workDateParam, coils: [], kpi: null, boxes: [], active_coil_count: 0, total_coil_count: 0 });
      }
      const placeholders = coilIds.map(() => "?").join(",");

      const kpiRows = await client.query(
        `SELECT COUNT(*) total_rows,
                SUM(RUN=1) run_rows,
                SUM(CASE WHEN CYCLETM > 0 THEN 1 ELSE 0 END) stroke_rows,
                ROUND(AVG(CASE WHEN CYCLETM > 0 THEN CYCLETM END), 2) avg_cycletm,
                ROUND(STDDEV(CASE WHEN CYCLETM > 0 THEN CYCLETM END), 2) stddev_cycletm,
                MAX(TIMESTAMP) last_ts
         FROM LEVELING_DATA WHERE DATE(TIMESTAMP) = ? AND COIL_ID IN (${placeholders})`,
        [workDateParam, ...coilIds],
      );
      const kpi = kpiRows[0] || null;

      const latestRows = await client.query(
        `SELECT t.COIL_ID, t.BOXIDX, t.POS, t.MOVELENSV, t.CUTLENSET, t.RUN, t.TIMESTAMP
         FROM (
           SELECT COIL_ID, BOXIDX, POS, MOVELENSV, CUTLENSET, RUN, TIMESTAMP,
                  ROW_NUMBER() OVER (PARTITION BY COIL_ID, BOXIDX ORDER BY TIMESTAMP DESC) rn
           FROM LEVELING_DATA
           WHERE DATE(TIMESTAMP) = ? AND COIL_ID IN (${placeholders}) AND BOXIDX IS NOT NULL
         ) t
         WHERE t.rn = 1
         ORDER BY t.COIL_ID, t.BOXIDX`,
        [workDateParam, ...coilIds],
      );

      const globalLastTs = kpi?.last_ts ? new Date(String(kpi.last_ts)).getTime() : null;
      const erpByCoil = new Map<string, Record<string, unknown>>();
      (coilRows as Array<Record<string, unknown>>).forEach((c) => erpByCoil.set(String(c.product_name), c));

      const boxes = (latestRows as Array<Record<string, unknown>>).map((b) => {
        const coilErp = erpByCoil.get(String(b.COIL_ID));
        const rowTs = b.TIMESTAMP ? new Date(String(b.TIMESTAMP)).getTime() : null;
        const isRecent = globalLastTs !== null && rowTs !== null && (globalLastTs - rowTs) <= 3 * 60 * 1000;
        let status: string;
        if (Number(b.RUN) === 1 && isRecent) status = "가동중";
        else if (coilErp?.status === "완료") status = "완료";
        else status = "준비";
        const cutlen = b.CUTLENSET ? Number(b.CUTLENSET) : 0;
        const moveLen = b.MOVELENSV ? Number(b.MOVELENSV) : 0;
        const progressPct = cutlen > 0 ? Math.min(100, Math.round((moveLen / cutlen) * 1000) / 10) : null;
        return {
          coil_id: b.COIL_ID,
          box_idx: b.BOXIDX,
          company_name: coilErp?.company_name ?? null,
          specification: coilErp?.specification ?? null,
          pos: b.MOVELENSV,
          cutlenset: b.CUTLENSET,
          progress_pct: progressPct,
          run: b.RUN,
          last_ts: b.TIMESTAMP,
          status,
        };
      });

      const activeCoilCount = new Set(boxes.filter((b) => b.status === "가동중").map((b) => b.coil_id)).size;
      const totalRows = kpi ? Number(kpi.total_rows) || 0 : 0;
      const runRows = kpi ? Number(kpi.run_rows) || 0 : 0;
      const utilizationPct = totalRows > 0 ? Math.round((runRows / totalRows) * 1000) / 10 : null;
      const cv = kpi && kpi.avg_cycletm && Number(kpi.avg_cycletm) > 0
        ? Math.round((Number(kpi.stddev_cycletm) / Number(kpi.avg_cycletm)) * 1000) / 10
        : null;

      return jsonResponse({
        ok: true,
        work_date: workDateParam,
        coils: coilRows,
        active_coil_count: activeCoilCount,
        total_coil_count: coilIds.length,
        kpi: kpi ? {
          total_rows: totalRows,
          run_rows: runRows,
          stroke_rows: Number(kpi.stroke_rows) || 0,
          avg_cycletm: kpi.avg_cycletm,
          stddev_cycletm: kpi.stddev_cycletm,
          cv_pct: cv,
          utilization_pct: utilizationPct,
        } : null,
        boxes,
      });
    }

    if (levelingStrokeDetail && levelingWorkDate) {
      const coilIdParam = levelingStrokeDetail;
      const boxFilter = boxIdx ? "AND BOXIDX = ?" : "";
      const boxParams = boxIdx ? [boxIdx] : [];

      const boxListRows = await client.query(
        `SELECT DISTINCT BOXIDX FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? AND BOXIDX IS NOT NULL ORDER BY BOXIDX`,
        [coilIdParam, levelingWorkDate],
      );

      const latestRows = await client.query(
        `SELECT * FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? ${boxFilter} ORDER BY TIMESTAMP DESC LIMIT 1`,
        [coilIdParam, levelingWorkDate, ...boxParams],
      );
      const latest = latestRows[0] || null;
      if (!latest) {
        return jsonResponse({ ok: false, coil_id: coilIdParam, error: "이 코일(박스)에 대한 레벨링 PLC 실측 기록이 없습니다." }, 404);
      }

      const strokeCountRows = await client.query(
        `SELECT COUNT(*) c FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? ${boxFilter} AND CYCLETM > 0`,
        [coilIdParam, levelingWorkDate, ...boxParams],
      );
      const strokeCount = strokeCountRows[0]?.c ?? 0;

      const rawRows = await client.query(
        `SELECT TIMESTAMP, BOXIDX, POS, MOVELENSV, MOVELENECO, SPEEDPPS, CUTSPEED, SPEEDSET,
                INVERTERSPEEDPER, INVERTERSPEEDCOEFF, CYCLETM, RUN, CUTLENSET, CUTLENCORR, ACCTM, DECTM, SLOWLENSET
         FROM LEVELING_DATA WHERE COIL_ID = ? AND DATE(TIMESTAMP) = ? ${boxFilter}
         ORDER BY TIMESTAMP DESC LIMIT 300`,
        [coilIdParam, levelingWorkDate, ...boxParams],
      );
      const rawAsc = (rawRows as Array<Record<string, unknown>>).slice().reverse();

      const strokes = rawAsc.filter((r) => Number(r.CYCLETM) > 0);
      const cycleVals = strokes.map((r) => Number(r.CYCLETM)).filter((v) => Number.isFinite(v));
      const meanCycle = cycleVals.length ? cycleVals.reduce((s, v) => s + v, 0) / cycleVals.length : null;
      const variance = cycleVals.length && meanCycle !== null
        ? cycleVals.reduce((s, v) => s + (v - meanCycle) ** 2, 0) / cycleVals.length
        : null;
      const stdCycle = variance !== null ? Math.sqrt(variance) : null;
      const cvPct = meanCycle && stdCycle !== null && meanCycle > 0 ? Math.round((stdCycle / meanCycle) * 1000) / 10 : null;
      const anomalyThreshold = meanCycle !== null && stdCycle !== null ? meanCycle + stdCycle : null;

      const strokesWithFlag = strokes.map((r) => ({
        timestamp: r.TIMESTAMP,
        box_idx: r.BOXIDX,
        cycletm: r.CYCLETM,
        is_anomaly: anomalyThreshold !== null && Number(r.CYCLETM) > anomalyThreshold,
      }));

      const runRawRows = rawAsc.filter((r) => Number(r.RUN) === 1);
      const slowRows = runRawRows.filter((r) => {
        const v = Number(r.INVERTERSPEEDPER);
        return Number.isFinite(v) && v >= 1 && v <= 5;
      });
      const slowPct = runRawRows.length ? Math.round((slowRows.length / runRawRows.length) * 1000) / 10 : null;

      const coeffVals = rawAsc.map((r) => Number(r.INVERTERSPEEDCOEFF)).filter((v) => Number.isFinite(v));
      const coeffMean = coeffVals.length ? coeffVals.reduce((s, v) => s + v, 0) / coeffVals.length : null;
      const coeffVariance = coeffVals.length && coeffMean !== null
        ? coeffVals.reduce((s, v) => s + (v - coeffMean) ** 2, 0) / coeffVals.length
        : null;
      const coeffStd = coeffVariance !== null ? Math.round(Math.sqrt(coeffVariance) * 100) / 100 : null;

      const histogram = Array.from({ length: 10 }, (_, i) => ({ bucket: `${i}-${i + 1}`, count: 0 }));
      cycleVals.forEach((v) => {
        const idx = Math.min(9, Math.max(0, Math.floor(v)));
        histogram[idx].count += 1;
      });

      const theoreticalPerHour = meanCycle && meanCycle > 0 ? Math.round(3600 / meanCycle) : null;

      return jsonResponse({
        ok: true,
        coil_id: coilIdParam,
        work_date: levelingWorkDate,
        box_idx: boxIdx || null,
        boxes: (boxListRows as Array<{ BOXIDX: unknown }>).map((b) => b.BOXIDX),
        spec: {
          cutlenset: latest.CUTLENSET,
          cutlencorr: latest.CUTLENCORR,
          acctm: latest.ACCTM,
          dectm: latest.DECTM,
          slowlenset: latest.SLOWLENSET,
          inverterspeedcoeff: latest.INVERTERSPEEDCOEFF,
          stroke_count: strokeCount,
        },
        strokes: strokesWithFlag,
        raw_log: rawAsc.slice(-100),
        stats: {
          mean_cycletm: meanCycle !== null ? Math.round(meanCycle * 100) / 100 : null,
          stddev_cycletm: stdCycle !== null ? Math.round(stdCycle * 100) / 100 : null,
          cv_pct: cvPct,
          slow_pct: slowPct,
          coeff_stddev: coeffStd,
          theoretical_per_hour: theoreticalPerHour,
          histogram,
          coeff_series: rawAsc.slice(-100).map((r) => ({ t: r.TIMESTAMP, v: r.INVERTERSPEEDCOEFF })),
        },
      });
    }

    if (coilId) {
      const erpRows = await client.query(
        `SELECT company_name, work_type, specification, original_weight, used_weight, status, work_date, started_at, update_time
         FROM erp_data WHERE product_name = ? ORDER BY update_time DESC LIMIT 1`,
        [coilId],
      );
      const erp = erpRows[0] || null;

      const summaryRows = await client.query(
        `SELECT COUNT(*) cnt, MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts,
                ROUND(AVG(CASE WHEN RUN=1 THEN LINE_SPEED_VALUE END),1) avg_speed,
                ROUND(MAX(LINE_SPEED_VALUE),1) max_speed,
                ROUND(MAX(LENGTH),1) max_length
         FROM plc_data WHERE COIL_ID = ?`,
        [coilId],
      );
      const summary = summaryRows[0] || null;

      if (!summary || !summary.cnt || Number(summary.cnt) === 0) {
        return jsonResponse({
          ok: false,
          coil_id: coilId,
          erp,
          error: "이 코일에 대한 PLC 텔레메트리 기록이 없습니다 (슬리팅2 라인 외 작업이거나, 2025-12-03 이전 작업일 수 있습니다).",
        }, 404);
      }

      const maxLen = Number(summary.max_length) || 0;
      const bucket = pickLengthBucket(maxLen);
      const tBucket = bucket * 2;

      const speedProfile = await client.query(
        `SELECT FLOOR(LENGTH/?)*? AS len_bucket, ROUND(AVG(LINE_SPEED_VALUE),1) AS speed
         FROM plc_data WHERE COIL_ID = ? AND RUN = 1 GROUP BY len_bucket ORDER BY len_bucket ASC`,
        [bucket, bucket, coilId],
      );

      const tensionProfile = await client.query(
        `SELECT FLOOR(LENGTH/?)*? AS len_bucket,
                ROUND(AVG(TENSION1),1) t1, ROUND(AVG(TENSION2),1) t2,
                ROUND(AVG(TENSION3),1) t3, ROUND(AVG(TENSION4),1) t4
         FROM plc_data WHERE COIL_ID = ? AND RUN = 1 GROUP BY len_bucket ORDER BY len_bucket ASC`,
        [tBucket, tBucket, coilId],
      );

      let group: Record<string, unknown> | null = null;
      const thicknessRaw = erp?.specification ? String(erp.specification).split(/x/i)[0] : null;
      const thickness = thicknessRaw ? parseFloat(thicknessRaw) : NaN;
      if (erp && !Number.isNaN(thickness)) {
        const peers = await client.query(
          `SELECT product_name FROM erp_data
           WHERE work_type IN ('SLITING','SLITING2') AND status='완료' AND product_name <> ?
             AND ABS(CAST(SUBSTRING_INDEX(specification,'X',1) AS DECIMAL(6,2)) - ?) < 0.03
           ORDER BY update_time DESC LIMIT 30`,
          [coilId, thickness],
        );
        const peerIds: string[] = (peers as Array<{ product_name: string }>).map((p) => p.product_name).filter(Boolean);
        if (peerIds.length >= 2) {
          const placeholders = peerIds.map(() => "?").join(",");
          const peerSpeeds = await client.query(
            `SELECT COIL_ID, ROUND(AVG(LINE_SPEED_VALUE),1) avg_speed
             FROM plc_data WHERE RUN=1 AND COIL_ID IN (${placeholders}) GROUP BY COIL_ID`,
            peerIds,
          );
          const valid = (peerSpeeds as Array<{ avg_speed: number | null }>).filter((r) => r.avg_speed !== null);
          if (valid.length >= 2) {
            const groupAvg = valid.reduce((s, r) => s + Number(r.avg_speed), 0) / valid.length;
            group = {
              thickness,
              groupAvgSpeed: Math.round(groupAvg * 10) / 10,
              groupCount: valid.length,
            };
          }
        }
      }

      return jsonResponse({
        ok: true,
        coil_id: coilId,
        erp,
        summary,
        bucket,
        tBucket,
        speedProfile,
        tensionProfile,
        group,
      });
    }

    if (recommendFor) {
      const targetRows = await client.query(
        `SELECT company_name, work_type, specification, original_weight, status, work_date
         FROM erp_data WHERE product_name = ? ORDER BY update_time DESC LIMIT 1`,
        [recommendFor],
      );
      const target = targetRows[0] || null;
      if (!target) {
        return jsonResponse({ ok: false, coil_id: recommendFor, error: "작업지시서를 찾을 수 없습니다." }, 404);
      }

      const thicknessRaw = target.specification ? String(target.specification).split(/x/i)[0] : null;
      const thickness = thicknessRaw ? parseFloat(thicknessRaw) : NaN;
      if (Number.isNaN(thickness)) {
        return jsonResponse({ ok: false, coil_id: recommendFor, target, error: "규격에서 두께를 읽을 수 없습니다." }, 400);
      }

      const peers = await client.query(
        `SELECT product_name FROM erp_data
         WHERE work_type IN ('SLITING','SLITING2') AND status='완료' AND product_name <> ?
           AND ABS(CAST(SUBSTRING_INDEX(specification,'X',1) AS DECIMAL(6,2)) - ?) < 0.03
         ORDER BY update_time DESC LIMIT 30`,
        [recommendFor, thickness],
      );
      const peerIds: string[] = (peers as Array<{ product_name: string }>).map((p) => p.product_name).filter(Boolean);

      if (peerIds.length < 2) {
        return jsonResponse({
          ok: false, coil_id: recommendFor, target, thickness, peerCount: peerIds.length,
          error: "동일 사양(두께 ±0.03mm) 완료 코일이 부족해 추천값을 계산할 수 없습니다.",
        }, 404);
      }

      const placeholders = peerIds.map(() => "?").join(",");

      const peerStats = await client.query(
        `SELECT COIL_ID, ROUND(MAX(LINE_SPEED_VALUE),1) max_speed, MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts
         FROM plc_data WHERE COIL_ID IN (${placeholders}) GROUP BY COIL_ID`,
        peerIds,
      );
      const validStats = (peerStats as Array<{ max_speed: number | null; start_ts: string; end_ts: string }>)
        .filter((r) => r.max_speed !== null && r.start_ts && r.end_ts);
      const recommendedCruiseSpeed = validStats.length
        ? Math.round((validStats.reduce((s, r) => s + Number(r.max_speed), 0) / validStats.length) * 10) / 10
        : null;
      const durations = validStats
        .map((r) => (new Date(r.end_ts).getTime() - new Date(r.start_ts).getTime()) / 1000)
        .filter((s) => Number.isFinite(s) && s > 0 && s < 3 * 3600);
      const avgDurationSec = durations.length ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length) : null;

      const bucket = 10;
      const speedProfile = await client.query(
        `SELECT FLOOR(LENGTH/?)*? AS len_bucket, ROUND(AVG(LINE_SPEED_VALUE),1) AS speed, COUNT(DISTINCT COIL_ID) coil_cnt
         FROM plc_data WHERE COIL_ID IN (${placeholders}) AND RUN = 1 GROUP BY len_bucket ORDER BY len_bucket ASC`,
        [bucket, bucket, ...peerIds],
      );
      const tensionProfile = await client.query(
        `SELECT FLOOR(LENGTH/?)*? AS len_bucket,
                ROUND(AVG(TENSION1),1) t1, ROUND(AVG(TENSION2),1) t2,
                ROUND(AVG(TENSION3),1) t3, ROUND(AVG(TENSION4),1) t4,
                COUNT(DISTINCT COIL_ID) coil_cnt
         FROM plc_data WHERE COIL_ID IN (${placeholders}) AND RUN = 1 GROUP BY len_bucket ORDER BY len_bucket ASC`,
        [bucket, bucket, ...peerIds],
      );

      const zoneRows = await client.query(
        `SELECT ROUND(AVG(TENSION1),1) t1, ROUND(AVG(TENSION2),1) t2, ROUND(AVG(TENSION3),1) t3, ROUND(AVG(TENSION4),1) t4
         FROM plc_data WHERE COIL_ID IN (${placeholders}) AND RUN=1 AND TENSION1 > 50`,
        peerIds,
      );
      const zone = zoneRows[0] || null;
      let zoneBalance: Record<string, unknown> | null = null;
      if (zone && zone.t1 !== null && zone.t2 !== null) {
        const gap = Math.round((Number(zone.t1) - Number(zone.t2)) * 10) / 10;
        zoneBalance = { t1: zone.t1, t2: zone.t2, t3: zone.t3, t4: zone.t4, gap, status: Math.abs(gap) <= 15 ? "정상" : "주의" };
      }

      const latestRows = await client.query(
        `SELECT TIMESTAMP, LENGTH, LINE_SPEED_VALUE, TENSION1, TENSION2, TENSION3, TENSION4, RUN
         FROM plc_data WHERE COIL_ID = ? ORDER BY TIMESTAMP DESC LIMIT 1`,
        [recommendFor],
      );
      const latest = latestRows[0] || null;

      return jsonResponse({
        ok: true,
        coil_id: recommendFor,
        target,
        thickness,
        peerCount: peerIds.length,
        recommendedCruiseSpeed,
        avgDurationSec,
        bucket,
        speedProfile,
        tensionProfile,
        zoneBalance,
        latest,
      });
    }

    if (durationFor) {
      const ids = durationFor.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40);
      const durationsById: Record<string, { avgDurationSec: number | null; peerCount: number }> = {};

      for (const id of ids) {
        try {
          const targetRows = await client.query(
            `SELECT specification FROM erp_data WHERE product_name = ? ORDER BY update_time DESC LIMIT 1`,
            [id],
          );
          const target = targetRows[0] || null;
          const thicknessRaw = target?.specification ? String(target.specification).split(/x/i)[0] : null;
          const thickness = thicknessRaw ? parseFloat(thicknessRaw) : NaN;
          if (!target || Number.isNaN(thickness)) {
            durationsById[id] = { avgDurationSec: null, peerCount: 0 };
            continue;
          }

          const peers = await client.query(
            `SELECT product_name FROM erp_data
             WHERE work_type IN ('SLITING','SLITING2') AND status='완료' AND product_name <> ?
               AND ABS(CAST(SUBSTRING_INDEX(specification,'X',1) AS DECIMAL(6,2)) - ?) < 0.03
             ORDER BY update_time DESC LIMIT 30`,
            [id, thickness],
          );
          const peerIds: string[] = (peers as Array<{ product_name: string }>).map((p) => p.product_name).filter(Boolean);
          if (peerIds.length < 2) {
            durationsById[id] = { avgDurationSec: null, peerCount: peerIds.length };
            continue;
          }

          const placeholders = peerIds.map(() => "?").join(",");
          const peerStats = await client.query(
            `SELECT COIL_ID, MIN(TIMESTAMP) start_ts, MAX(TIMESTAMP) end_ts
             FROM plc_data WHERE COIL_ID IN (${placeholders}) GROUP BY COIL_ID`,
            peerIds,
          );
          const durSecs = (peerStats as Array<{ start_ts: string; end_ts: string }>)
            .map((r) => (new Date(r.end_ts).getTime() - new Date(r.start_ts).getTime()) / 1000)
            .filter((s) => Number.isFinite(s) && s > 0 && s < 3 * 3600);
          const avgDurationSec = durSecs.length ? Math.round(durSecs.reduce((s, d) => s + d, 0) / durSecs.length) : null;
          durationsById[id] = { avgDurationSec, peerCount: peerIds.length };
        } catch (_e) {
          durationsById[id] = { avgDurationSec: null, peerCount: 0 };
        }
      }

      return jsonResponse({ ok: true, durations: durationsById });
    }

    if (workDate) {
      const rows = await client.query(
        `SELECT product_name, company_name, work_type, specification, original_weight, status, update_time
         FROM erp_data WHERE work_date = ? AND work_type IN ('SLITING','SLITING2') ORDER BY update_time DESC LIMIT 200`,
        [workDate],
      );
      return jsonResponse({ ok: true, work_date: workDate, rowCount: rows.length, rows });
    }

    const result: Record<string, unknown> = {};

    if (sql) {
      const trimmed = sql.trim().replace(/;+\s*$/, "");
      if (!/^select\s/i.test(trimmed)) {
        return jsonResponse({ ok: false, error: "SELECT 쿼리만 허용됩니다." }, 400);
      }
      if (/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i.test(trimmed)) {
        return jsonResponse({ ok: false, error: "쓰기성 키워드가 포함된 쿼리는 허용되지 않습니다." }, 400);
      }
      const rows = await client.query(trimmed);
      result.sql = trimmed;
      result.rowCount = Array.isArray(rows) ? rows.length : 0;
      result.rows = rows;
    } else if (table) {
      const cols = await client.query(
        `SELECT column_name, data_type, is_nullable, column_key, column_default, extra, column_comment FROM information_schema.columns WHERE table_schema=? AND table_name=? ORDER BY ordinal_position`,
        [LEVELER_DB_NAME, table],
      );
      let sample: unknown[] = [];
      try {
        sample = await client.query(`SELECT * FROM \`${table}\` ORDER BY 1 DESC LIMIT 5`);
      } catch (_e) {
        sample = await client.query(`SELECT * FROM \`${table}\` LIMIT 5`);
      }
      result.table = table;
      result.columns = cols;
      result.sample = sample;
    } else {
      const tables = await client.query(
        `SELECT table_name, table_rows, engine, create_time, table_comment FROM information_schema.tables WHERE table_schema=? ORDER BY table_name`,
        [LEVELER_DB_NAME],
      );
      result.tables = tables;
    }

    return jsonResponse(result);
  } catch (err) {
    return jsonResponse({ ok: false, error: String((err as Error)?.message || err) }, 500);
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
