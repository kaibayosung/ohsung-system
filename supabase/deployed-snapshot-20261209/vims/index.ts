// vims (2026-11-06) — VIMS(Postgres)+작업지시(erp_data,Maria)+PLC작업시간 + 이미지프록시 + 영상 직접다운로드(302) + 전체영상목록
// 2026-11-20: worklist — VIMS 서버(35432)가 꺼져 있어도 작업지시 목록은 돌려줌(vimsOk=false, vimsError). 예전엔 통째로 실패해 화면이 '작업 없음'으로 보였음.
import { Client } from "https://deno.land/x/postgres@v0.17.0/mod.ts";
import { Client as My } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const CORS: Record<string,string> = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, range", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Expose-Headers": "content-length, content-range, accept-ranges, content-disposition, location" };
const rep = (_k: string, v: unknown) => (typeof v === "bigint" ? Number(v) : v);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b, rep, 2), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const FILE_BASE = Deno.env.get("VIMS_FILE_BASE") || "";
const WEB_BASE = Deno.env.get("VIMS_WEB_BASE") || "";
const kstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
function fileUrl(path: string): string { const rel = path.replace(/\\/g, "/").replace(/^\/+/, ""); return FILE_BASE + "/" + rel.split("/").map(encodeURIComponent).join("/"); }

const EVENT_SELECT = `
  SELECT vir2.result_id, vir2.camera_id, vir2.camera_name, vir2.inspection_time,
         vir2.model_id, vir2.model_name, vir2.is_ng, vir2.max_score, vir2.anomaly_threshold,
         vir2.distance, vir2.distance_margin, vir2.review_status, vir2.external_key,
         vir2.image_path, vir2.heatmap_path, vir2.video_path,
         vdo.class_id, coalesce(vdo.class_name,'iad') AS class_name, vdo.class_color,
         vum.model_type, vum.gpu_name
  FROM vm_inspection_result2 vir2
  LEFT JOIN LATERAL (SELECT * FROM vm_detected_object vdo WHERE vdo.result_id=vir2.result_id ORDER BY vdo.object_seq ASC LIMIT 1) vdo ON true
  LEFT JOIN vm_uploaded_model vum ON vir2.model_id=vum.model_id`;

async function conn(): Promise<Client> {
  const pw = Deno.env.get("VIMS_DB_PASS") || ""; if (!pw) throw new Error("VIMS_DB_PASS 시크릿이 없습니다.");
  const cl = new Client({ hostname: Deno.env.get("VIMS_DB_HOST") || "", port: parseInt(Deno.env.get("VIMS_DB_PORT") || "", 10), user: Deno.env.get("VIMS_DB_USER") || "", password: pw, database: Deno.env.get("VIMS_DB_NAME") || "", tls: { enabled: false }, connection: { attempts: 1 } });
  await cl.connect(); return cl;
}
async function maria(): Promise<My> {
  const pw = Deno.env.get("LEVELER_DB_PASS") || ""; if (!pw) throw new Error("LEVELER_DB_PASS 시크릿이 없습니다.");
  return await new My().connect({ hostname: Deno.env.get("LEVELER_DB_HOST") || "", port: parseInt(Deno.env.get("LEVELER_DB_PORT") || "", 10), username: Deno.env.get("LEVELER_DB_USER") || "", password: pw, db: Deno.env.get("LEVELER_DB_NAME") || "", timeout: 20000 });
}
function withUrls(r: Record<string, unknown>): Record<string, unknown> {
  const api = "?mode=img&path="; const vp = r.video_path ? encodeURIComponent(String(r.video_path)) : null;
  r.image_url = r.image_path ? api + encodeURIComponent(String(r.image_path)) : null;
  r.heatmap_url = r.heatmap_path ? api + encodeURIComponent(String(r.heatmap_path)) : null;
  r.video_url = vp ? api + vp : null;
  r.video_dl = vp ? api + vp + "&redirect=1" : null;
  return r;
}
async function webToken(): Promise<string | null> {
  const id = Deno.env.get("VIMS_WEB_USER") || ""; const pw = Deno.env.get("VIMS_WEB_PASS") || ""; // REDACTED: Supabase 비밀값으로 설정
  const r = await fetch(WEB_BASE + "/vims/v1/auth/login/false", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, password: pw }) });
  return r.headers.get("authorization");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const q = new URL(req.url).searchParams;
  const mode = q.get("mode") || "overview";

  if (mode === "img" || mode === "probe") {
    const path = q.get("path") || "";
    if (!/^(event|system-events|saved)[\\/]/.test(path)) return json({ ok: false, error: "path는 event/ system-events/ saved/ 로 시작해야 합니다." }, 400);
    const url = fileUrl(path);
    if (mode === "probe") { try { const r = await fetch(url); return json({ ok: true, url, status: r.status, contentType: r.headers.get("content-type"), len: r.headers.get("content-length") }); } catch (e) { return json({ ok: false, url, error: String((e as Error)?.message || e) }, 502); } }
    if (q.get("redirect")) return new Response(null, { status: 302, headers: { ...CORS, "Location": url, "Cache-Control": "no-store" } });
    try {
      const range = req.headers.get("range");
      const r = await fetch(url, { headers: range ? { range } : {} });
      const h: Record<string,string> = { ...CORS, "Content-Type": r.headers.get("content-type") || "application/octet-stream", "Cache-Control": "public, max-age=3600" };
      const cl2 = r.headers.get("content-length"); if (cl2) h["Content-Length"] = cl2;
      const ar = r.headers.get("accept-ranges"); if (ar) h["Accept-Ranges"] = ar;
      const cr = r.headers.get("content-range"); if (cr) h["Content-Range"] = cr;
      return new Response(r.body, { status: r.status, headers: h });
    } catch (e) { return new Response("proxy error: " + String((e as Error)?.message || e), { status: 502, headers: CORS }); }
  }

  if (mode === "coilvideos") {
    const coil = (q.get("coil") || "").trim();
    if (!coil) return json({ ok: false, error: "coil 필요" }, 400);
    try {
      const token = await webToken();
      if (!token) return json({ ok: false, error: "대시보드 로그인 실패" }, 502);
      const wr = await fetch(WEB_BASE + "/vims/v1/work/" + encodeURIComponent(coil), { headers: { authorization: "Bearer " + token } });
      if (!wr.ok) return json({ ok: false, error: "work API " + wr.status }, 502);
      const wj = await wr.json();
      const videos: string[] = (wj && wj.data && wj.data.videos) || [];
      const items = videos.map((u) => {
        let path = ""; try { path = decodeURIComponent(new URL(u).pathname.replace(/^\//, "")); } catch (_e) { path = String(u); }
        const name = path.split("/").pop() || path;
        const merged = /-merged\//.test(path) || /merged/i.test(name);
        const direct = /^saved\//.test(path) ? fileUrl(path) : u;
        const redirect = /^saved\//.test(path) ? ("?mode=img&path=" + encodeURIComponent(path) + "&redirect=1") : null;
        return { name, merged, direct, redirect };
      });
      return json({ ok: true, coil, count: items.length, videos: items });
    } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e) }, 500); }
  }

  if (mode === "worklist") {
    const date = (q.get("date") || kstToday()).slice(0, 10);
    const wtype = (q.get("wtype") || "SLITING2").replace(/[^A-Z0-9]/gi, "");
    let my: My | null = null, cl: Client | null = null;
    let vimsOk = true, vimsError: string | null = null;
    try {
      my = await maria();
      const erp = (await my.query(`SELECT company_name company, product_name coil, specification spec, original_weight oweight, used_weight uweight, unit_price price, amount, status, DATE_FORMAT(work_date,'%Y-%m-%d') wdate FROM erp_data WHERE work_type=? AND DATE(work_date)=? ORDER BY company_name, product_name`, [wtype, date])) as any[];
      const coils = Array.from(new Set(erp.map((r) => String(r.coil || "").trim()).filter((x) => x)));
      const ngmap: Record<string, any> = {}; const plcmap: Record<string, any> = {};
      if (coils.length) {
        const ph = coils.map(() => "?").join(",");
        // 실제 작업시간(시작~끝) — 슬리터 PLC(plc_data), TIMESTAMP는 KST 저장
        try { const plc = (await my.query(`SELECT coil_id coil, DATE_FORMAT(MIN(TIMESTAMP),'%H:%i') ws, DATE_FORMAT(MAX(TIMESTAMP),'%H:%i') we, COUNT(*) n FROM plc_data WHERE coil_id IN (${ph}) GROUP BY coil_id`, coils)) as any[]; for (const r of plc) plcmap[String(r.coil).trim()] = { ws: r.ws, we: r.we, pn: Number(r.n) || 0 }; } catch (_e) { /* */ }
        // VIMS 결함 집계 — VIMS 서버가 꺼져 있어도 작업지시 목록은 보여준다
        try {
          cl = await conn();
          const rows = (await cl.queryObject<any>(`SELECT external_key k, count(*)::int ng, sum(CASE WHEN review_status='UNREVIEWED' THEN 1 ELSE 0 END)::int un, count(DISTINCT camera_id)::int cams, min(inspection_time)::bigint t0, max(inspection_time)::bigint t1 FROM vm_inspection_result2 WHERE external_key = ANY($1) GROUP BY external_key`, [coils])).rows;
          for (const r of rows) ngmap[String(r.k).trim()] = { ng: Number(r.ng) || 0, un: Number(r.un) || 0, cams: Number(r.cams) || 0, t0: r.t0 != null ? Number(r.t0) : null, t1: r.t1 != null ? Number(r.t1) : null };
        } catch (e) { vimsOk = false; vimsError = String((e as Error)?.message || e); }
      }
      const list = erp.map((r) => { const c = String(r.coil || "").trim(); const n = ngmap[c] || { ng: 0, un: 0, cams: 0, t0: null, t1: null }; const p = plcmap[c] || {}; return { coil: c, company: r.company ?? null, spec: r.spec ?? null, oweight: r.oweight != null ? Number(r.oweight) : null, uweight: r.uweight != null ? Number(r.uweight) : null, price: r.price != null ? Number(r.price) : null, amount: r.amount != null ? Number(r.amount) : null, status: r.status ?? null, wdate: r.wdate ?? null, ng: n.ng, unreviewed: n.un, cams: n.cams, t_start: n.t0, t_end: n.t1, work_start: p.ws ?? null, work_end: p.we ?? null }; });
      return json({ ok: true, date, wtype, count: list.length, vimsOk, vimsError, coils: list });
    } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e) }, 500); }
    finally { try { await my?.close(); } catch (_e) { /* */ } try { await cl?.end(); } catch (_e) { /* */ } }
  }

  let cl: Client | null = null;
  try {
    cl = await conn();
    if (mode === "cols") { const t = (q.get("t") || "vm_inspection_result2").replace(/[^a-z0-9_]/gi, ""); const cols = (await cl.queryObject(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name='${t}' ORDER BY ordinal_position`)).rows; return json({ ok: true, table: t, cols }); }
    if (mode === "overview") { const want = ["vm_inspection_result2", "vm_detected_object", "vm_model_class_info", "vm_camera", "vm_uploaded_model"]; const counts: Record<string, unknown> = {}; for (const t of want) { try { counts[t] = (await cl.queryObject<{ n: number }>(`SELECT count(*)::int n FROM ${t}`)).rows[0].n; } catch (_e) { counts[t] = "ERR"; } } return json({ ok: true, connected: true, counts }); }
    if (mode === "classes") { const classes = (await cl.queryObject("SELECT model_id, class_id, class_name, class_color FROM vm_model_class_info ORDER BY model_id, class_id")).rows; return json({ ok: true, classes }); }
    if (mode === "cameras") { let cams: unknown[] = []; try { cams = (await cl.queryObject("SELECT camera_id, camera_name, camera_status, camera_host, model_id FROM vm_camera ORDER BY camera_id")).rows; } catch (_e) { /* */ } const used = (await cl.queryObject("SELECT camera_id, camera_name, count(*)::int n FROM vm_inspection_result2 GROUP BY camera_id, camera_name ORDER BY camera_id")).rows; return json({ ok: true, cameras: cams, used }); }
    if (mode === "coils") {
      const date = (q.get("date") || "").replace(/[^0-9-]/g, ""); let where = "external_key IS NOT NULL";
      if (date) { const fromMs = `(EXTRACT(EPOCH FROM ((DATE '${date}')::timestamp - INTERVAL '9 hours'))*1000)`; where += ` AND inspection_time >= ${fromMs} AND inspection_time < ${fromMs} + 86400000`; }
      const rows = (await cl.queryObject(`SELECT external_key, count(*)::int total, sum(CASE WHEN is_ng THEN 1 ELSE 0 END)::int ng, count(DISTINCT camera_id)::int cams, min(inspection_time)::bigint t_start, max(inspection_time)::bigint t_end, sum(CASE WHEN review_status='UNREVIEWED' THEN 1 ELSE 0 END)::int unreviewed FROM vm_inspection_result2 WHERE ${where} GROUP BY external_key ORDER BY max(inspection_time) DESC LIMIT 200`)).rows;
      return json({ ok: true, date, coils: rows });
    }
    if (mode === "coil") {
      const key = (q.get("key") || "").replace(/'/g, ""); if (!key) return json({ ok: false, error: "key 필요" }, 400);
      const ngOnly = q.get("ng") === "1"; const date = (q.get("date") || "").replace(/[^0-9-]/g, ""); let dcl = "";
      if (date) { const fromMs = `(EXTRACT(EPOCH FROM ((DATE '${date}')::timestamp - INTERVAL '9 hours'))*1000)`; dcl = ` AND vir2.inspection_time >= ${fromMs} AND vir2.inspection_time < ${fromMs} + 86400000`; }
      const rows = (await cl.queryObject(`${EVENT_SELECT} WHERE vir2.external_key='${key}' ${ngOnly ? "AND vir2.is_ng=true" : ""}${dcl} ORDER BY vir2.inspection_time ASC LIMIT 2000`)).rows;
      return json({ ok: true, key, count: rows.length, results: rows.map((r) => withUrls(r as Record<string, unknown>)) });
    }
    if (mode === "recent") { const lim = Math.min(50, Math.max(1, parseInt(q.get("limit") || "8", 10))); const rows = (await cl.queryObject(`${EVENT_SELECT} ORDER BY vir2.result_id DESC LIMIT ${lim}`)).rows; return json({ ok: true, count: rows.length, results: rows.map((r) => withUrls(r as Record<string, unknown>)) }); }
    return json({ ok: false, error: "mode=overview|classes|cameras|coils|coil|worklist|coilvideos|recent|cols|img|probe" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e) }, 500); }
  finally { try { await cl?.end(); } catch (_e) { /* */ } }
});
