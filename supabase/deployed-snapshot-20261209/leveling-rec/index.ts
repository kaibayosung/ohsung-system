import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const H = "FACTORY-HOST.invalid", P = 0, U = "ohsung", PW = "", DB = "ohsung"; // REDACTED: Supabase 비밀값으로 설정
const CORS: Record<string,string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
function J(b: unknown, s = 200) {
  return new Response(JSON.stringify(b, null, 1), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const coil = u.searchParams.get("coil");
  const cutlen = u.searchParams.get("cutlen");
  if (!coil) return J({ ok: false, error: "coil param required" }, 400);

  let c: Client | null = null;
  try {
    c = await new Client().connect({ hostname: H, port: P, username: U, password: PW, db: DB, timeout: 15000 });

    const tr = await c.query(
      `SELECT company_name, specification FROM erp_data WHERE product_name=? AND work_type='LEVELLING' ORDER BY update_time DESC LIMIT 1`,
      [coil],
    );
    const target = tr[0] || null;
    if (!target || !target.specification) return J({ ok: false, coil, error: "규격/작업지시서를 찾을 수 없습니다." }, 404);
    const spec = String(target.specification);
    const thk = parseFloat(spec.split(/x/i)[0]);

    let peers = await c.query(
      `SELECT DISTINCT product_name FROM erp_data WHERE work_type='LEVELLING' AND status='완료' AND specification=? AND product_name<>? ORDER BY update_time DESC LIMIT 80`,
      [spec, coil],
    );
    let ids = (peers as Array<{ product_name: string }>).map((p) => p.product_name).filter(Boolean);
    let specMode = "exact-spec";
    if (ids.length < 3 && !Number.isNaN(thk)) {
      const p2 = await c.query(
        `SELECT DISTINCT product_name FROM erp_data WHERE work_type='LEVELLING' AND status='완료' AND product_name<>? AND ABS(CAST(SUBSTRING_INDEX(specification,'X',1) AS DECIMAL(6,2))-?)<0.03 ORDER BY update_time DESC LIMIT 80`,
        [coil, thk],
      );
      ids = (p2 as Array<{ product_name: string }>).map((p) => p.product_name).filter(Boolean);
      specMode = "thickness±0.03";
    }
    if (ids.length < 2) return J({ ok: false, coil, target, peerCount: ids.length, error: "같은 규격 완료 코일이 부족합니다." }, 404);

    const ph = ids.map(() => "?").join(",");
    const bad = await c.query(
      `SELECT DISTINCT coil_id FROM flatness_plate WHERE coil_id IN (${ph}) AND final_judge<>'OK'
       UNION SELECT DISTINCT coil_id FROM detection_alert WHERE coil_id IN (${ph})`,
      [...ids, ...ids],
    );
    const badset = new Set((bad as Array<{ coil_id: string }>).map((r) => r.coil_id));
    let good = ids.filter((id) => !badset.has(id));
    let qmode = "good-only";
    if (good.length < 3) { good = ids; qmode = "all(품질표본부족)"; }
    const gph = good.map(() => "?").join(",");

    const cutN = cutlen ? Number(cutlen) : NaN;
    const cutC = (!Number.isNaN(cutN) && cutN > 0) ? ` AND CUTLENSET BETWEEN ${Math.round(cutN - 15)} AND ${Math.round(cutN + 15)}` : "";
    const sel = `SELECT ROUND(AVG(SPEEDSET),1) ss,ROUND(AVG(ACCTM),1) acc,ROUND(AVG(DECTM),1) de,ROUND(AVG(SLOWLENSET)) slow,ROUND(AVG(INVERTERSPEEDCOEFF),1) coef,ROUND(AVG(INVERTERSPEEDPER),1) ld,ROUND(STD(INVERTERSPEEDPER),1) lsd,ROUND(AVG(CASE WHEN INVERTERSPEEDPER>=20 THEN INVERTERSPEEDPER END),1) cl,ROUND(STD(CASE WHEN INVERTERSPEEDPER>=20 THEN INVERTERSPEEDPER END),1) clsd,ROUND(AVG(CASE WHEN CYCLETM>0 THEN CYCLETM END),1) cyc,COUNT(*) n FROM LEVELING_DATA WHERE COIL_ID IN (${gph}) AND RUN=1 AND INVERTERSPEEDPER>0`;
    let rows = await c.query(sel + cutC, good);
    let rec = rows[0] || null;
    let cutMatched = true;
    if (!rec || !rec.n || Number(rec.n) < 40) {
      rows = await c.query(sel, good);
      rec = rows[0] || rec;
      cutMatched = false;
    }

    return J({
      ok: true, coil, target, specification: spec, thickness: thk,
      specMode, qualityMode: qmode, cutMatched,
      peerCount: ids.length, goodCount: good.length, excludedCount: ids.length - good.length,
      rec,
    });
  } catch (e) {
    return J({ ok: false, error: String((e as Error)?.message || e) }, 500);
  } finally {
    if (c) { try { await c.close(); } catch (_e) { /* ignore */ } }
  }
});
