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
  return new Response(JSON.stringify(body, null, 1), { status, headers: { "Content-Type": "application/json", ...CORS } });
}

// 레벨러 평탄도 모니터 전용 — flatness_plate(장별 판정) + detection_alert(불량 알림) 집계.
// param: coil_id(선택), date(YYYY-MM-DD, 미지정시 최근), limit.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const coilIdParam = url.searchParams.get("coil_id") || "";
  const dateParam = url.searchParams.get("date") || "";
  const limit = Math.min(50, Number(url.searchParams.get("limit")) || 15);

  let client: Client | null = null;
  try {
    client = await new Client().connect({ hostname: DB_HOST, port: DB_PORT, username: DB_USER, password: DB_PASS, db: DB_NAME, timeout: 15000 });

    // 최근 데이터 보유 코일 목록(피커용)
    const coilList = await client.query(
      `SELECT coil_id, COUNT(*) plates, MAX(captured_at) last_at,
              SUM(CASE WHEN final_judge<>'OK' THEN 1 ELSE 0 END) ng
       FROM flatness_plate WHERE coil_id IS NOT NULL AND coil_id<>'' AND LENGTH(coil_id)>=5
       GROUP BY coil_id ORDER BY last_at DESC LIMIT 12`,
    );

    // 대상 코일 해석
    let coilId = coilIdParam;
    if (!coilId) {
      let r;
      if (dateParam) {
        r = await client.query(`SELECT coil_id FROM flatness_plate WHERE DATE(captured_at)=? ORDER BY captured_at DESC LIMIT 1`, [dateParam]);
      } else {
        r = await client.query(`SELECT coil_id FROM flatness_plate ORDER BY captured_at DESC LIMIT 1`);
      }
      coilId = (r as Array<{ coil_id: string }>)[0]?.coil_id || "";
    }

    if (!coilId) {
      return json({ ok: true, coil_id: null, has_data: false, coil_list: coilList, note: "평탄도 데이터가 아직 없습니다." });
    }

    // 전체 집계
    const ovRows = await client.query(
      `SELECT COUNT(*) plates,
              SUM(CASE WHEN final_judge='OK' THEN 1 ELSE 0 END) ok_cnt,
              SUM(CASE WHEN final_judge<>'OK' THEN 1 ELSE 0 END) ng_cnt,
              MIN(captured_at) first_at, MAX(captured_at) last_at
       FROM flatness_plate WHERE coil_id=?`, [coilId]);
    const overall = (ovRows as Array<Record<string, unknown>>)[0] || null;
    const plates = overall ? Number(overall.plates) || 0 : 0;

    if (plates === 0) {
      return json({ ok: true, coil_id: coilId, has_data: false, coil_list: coilList, note: "이 코일은 평탄도 검출 데이터가 없습니다(장비 가동 시 수집)." });
    }

    // 박스별
    const boxRows = await client.query(
      `SELECT box_idx,
              COUNT(*) plates,
              SUM(CASE WHEN final_judge<>'OK' THEN 1 ELSE 0 END) ng
       FROM flatness_plate WHERE coil_id=? GROUP BY box_idx ORDER BY box_idx`, [coilId]);

    // 최근 판(추세용) + 최신 특징값
    const recentPlates = await client.query(
      `SELECT plate_seq, box_idx, captured_at, final_judge, rule_judge, worst_feature, rule_score,
              jump_value, local_dev_value, resid_value, bow_value, gap_value, edge_dev_value, feature_thresholds
       FROM flatness_plate WHERE coil_id=? ORDER BY captured_at DESC LIMIT ?`, [coilId, limit]);
    const rpArr = recentPlates as Array<Record<string, unknown>>;
    const latest = rpArr[0] || null;
    let thresholds: Record<string, number> = { jump: 0.8, local_dev: 0.8, resid: 3.117, bow: 5.0, gap: 10.0, edge_dev: 5.0 };
    if (latest && latest.feature_thresholds) {
      try { thresholds = { ...thresholds, ...JSON.parse(String(latest.feature_thresholds)) }; } catch (_e) { /* keep default */ }
    }

    // 최근 불량 알림(이미지경로 포함)
    const alerts = await client.query(
      `SELECT id, captured_at, box_idx, plate_seq, metric, score, threshold, image_path,
              worst_feature_dummy := NULL AS _dummy,
              jump_value, local_dev_value, resid_value, bow_value, gap_value, edge_dev_value, human_label
       FROM detection_alert WHERE coil_id=? ORDER BY captured_at DESC LIMIT ?`, [coilId, limit]).catch(async () => {
        // worst_feature_dummy 구문 미지원 DB 대비 안전 재시도
        return await client!.query(
          `SELECT id, captured_at, box_idx, plate_seq, metric, score, threshold, image_path,
                  jump_value, local_dev_value, resid_value, bow_value, gap_value, edge_dev_value, human_label
           FROM detection_alert WHERE coil_id=? ORDER BY captured_at DESC LIMIT ?`, [coilId, limit]);
      });

    // 특징별 최대/평균 (전체 코일)
    const featRows = await client.query(
      `SELECT ROUND(MAX(jump_value),3) jump_max, ROUND(AVG(jump_value),3) jump_avg,
              ROUND(MAX(local_dev_value),3) local_dev_max, ROUND(AVG(local_dev_value),3) local_dev_avg,
              ROUND(MAX(resid_value),3) resid_max, ROUND(AVG(resid_value),3) resid_avg,
              ROUND(MAX(bow_value),3) bow_max, ROUND(AVG(bow_value),3) bow_avg,
              ROUND(MAX(gap_value),3) gap_max, ROUND(AVG(gap_value),3) gap_avg,
              ROUND(MAX(edge_dev_value),3) edge_dev_max, ROUND(AVG(edge_dev_value),3) edge_dev_avg
       FROM flatness_plate WHERE coil_id=?`, [coilId]);
    const feat = (featRows as Array<Record<string, unknown>>)[0] || {};

    const okCnt = overall ? Number(overall.ok_cnt) || 0 : 0;
    const ngCnt = overall ? Number(overall.ng_cnt) || 0 : 0;
    const overallJudge = ngCnt === 0 ? "OK" : (ngCnt / plates >= 0.15 ? "NG" : "주의");

    return json({
      ok: true,
      coil_id: coilId,
      has_data: true,
      overall: {
        plates, ok: okCnt, ng: ngCnt,
        ng_rate: plates ? Math.round((ngCnt / plates) * 1000) / 10 : 0,
        first_at: overall?.first_at, last_at: overall?.last_at,
        judge: overallJudge,
      },
      thresholds,
      features: {
        jump: { max: feat.jump_max, avg: feat.jump_avg, th: thresholds.jump },
        local_dev: { max: feat.local_dev_max, avg: feat.local_dev_avg, th: thresholds.local_dev },
        resid: { max: feat.resid_max, avg: feat.resid_avg, th: thresholds.resid },
        bow: { max: feat.bow_max, avg: feat.bow_avg, th: thresholds.bow },
        gap: { max: feat.gap_max, avg: feat.gap_avg, th: thresholds.gap },
        edge_dev: { max: feat.edge_dev_max, avg: feat.edge_dev_avg, th: thresholds.edge_dev },
      },
      latest_plate: latest ? {
        plate_seq: latest.plate_seq, box_idx: latest.box_idx, captured_at: latest.captured_at,
        final_judge: latest.final_judge, worst_feature: latest.worst_feature,
        values: {
          jump: latest.jump_value, local_dev: latest.local_dev_value, resid: latest.resid_value,
          bow: latest.bow_value, gap: latest.gap_value, edge_dev: latest.edge_dev_value,
        },
      } : null,
      per_box: boxRows,
      recent_plates: rpArr.map((p) => ({
        plate_seq: p.plate_seq, box_idx: p.box_idx, captured_at: p.captured_at,
        final_judge: p.final_judge, worst_feature: p.worst_feature, rule_score: p.rule_score,
      })),
      recent_alerts: (alerts as Array<Record<string, unknown>>).map((a) => ({
        id: a.id, captured_at: a.captured_at, box_idx: a.box_idx, plate_seq: a.plate_seq,
        metric: a.metric, score: a.score, threshold: a.threshold, image_path: a.image_path,
        human_label: a.human_label,
        values: { jump: a.jump_value, local_dev: a.local_dev_value, resid: a.resid_value, bow: a.bow_value, gap: a.gap_value, edge_dev: a.edge_dev_value },
      })),
      coil_list: coilList,
    });
  } catch (err) {
    return json({ ok: false, error: String((err as Error)?.message || err) }, 500);
  } finally {
    if (client) { try { await client.close(); } catch (_e) { /* ignore */ } }
  }
});
