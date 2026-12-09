// dashboard-instant-sync v17 (2026-11-20) 배포본(주석 제거) — 주석 포함 원본: 저장소 supabase/functions/dashboard-instant-sync/index.ts
// v17: 그린ERP 로그인 세션 재사용(greenp_session 캐시 25분), 실패 시 1회 재로그인. 매분 로그인으로 인한 IP 차단(11/17·11/19) 예방.
import forge from "npm:node-forge@1.3.1";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { Client as MysqlClient } from "https://deno.land/x/mysql@v2.12.1/mod.ts";
const GREENP_BASE = "http://greenpweb.co.kr";
const DASHBOARD_BASE = "http://FACTORY-HOST.invalid:0";
const LEVELER_DB_HOST = Deno.env.get("LEVELER_DB_HOST") || "";
const LEVELER_DB_PORT = parseInt(Deno.env.get("LEVELER_DB_PORT") || "", 10);
const LEVELER_DB_USER = Deno.env.get("LEVELER_DB_USER") || "";
const LEVELER_DB_PASS = Deno.env.get("LEVELER_DB_PASS") || "";
const LEVELER_DB_NAME = Deno.env.get("LEVELER_DB_NAME") || "";
const ADOPT_WINDOW_DAYS = 14;
const CATCHUP_DAYS = 3;
const ORPHAN_MASS_WARN = 5;
const ROLLED_CONTENT_EVERY_MIN = 10;
const CLAIM_STALE_MS = 3 * 60 * 1e3;
function parseSetCookie(headers) {
 const raw = headers.get("set-cookie");
 if (!raw) return "";
 return raw.split(/,(?=[^ ]+=)/).map((c) => c.split(";")[0]).join("; ");
}
function makeRandomKey(len) {
 const map = "abcdefghijklmnopqrstuvwxyz0123456789~!@#%^&*()_+';,./";
 let key = "";
 for (let i = 0; i < len; i++) key += map.charAt(Math.floor(Math.random() * map.length));
 return key;
}
async function aesEncryptHex(plaintext, keyStr) {
 const enc = new TextEncoder();
 const keyBytes = enc.encode(keyStr);
 const iv = new Uint8Array(16);
 const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, ["encrypt"]);
 const ciphertext = await crypto.subtle.encrypt({ name: "AES-CBC", iv }, cryptoKey, enc.encode(plaintext));
 const bytes = new Uint8Array(ciphertext);
 let hex = "";
 for (const b of bytes) hex += b.toString(16).padStart(2, "0");
 return hex;
}
async function greenpLogin() {
 const t0 = performance.now();
 const user = Deno.env.get("GREENP_USER") || "";
 const pass = Deno.env.get("GREENP_PASS") || "";
 if (!user || !pass) throw new Error("GREENP_USER / GREENP_PASS 시크릿이 설정되어 있지 않습니다.");
 const keyRes = await fetch(`${GREENP_BASE}/greenp/pmem/login_do.php`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ submitType: "create_key" }).toString()
 });
 const keyCookie = parseSetCookie(keyRes.headers);
 const keyJson = await keyRes.json();
 if (keyJson.result_cd !== "OK") throw new Error("RSA 키 발급 실패: " + keyJson.message);
 const publicKeyPem = keyJson.public_key;
 const paramString = `----------------<userid>${user}</userid><userpw>${pass}</userpw>`;
 const cryptKey = makeRandomKey(32);
 const reqDataHex = await aesEncryptHex(paramString, cryptKey);
 const publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
 const encryptedBytes = publicKey.encrypt(cryptKey, "RSAES-PKCS1-V1_5");
 const cryptKeyEncB64 = forge.util.encode64(encryptedBytes);
 const loginRes = await fetch(`${GREENP_BASE}/greenp/pmem/login_do.php`, {
  method: "POST",
  headers: {
   "Content-Type": "application/x-www-form-urlencoded",
   ...keyCookie ? { Cookie: keyCookie } : {}
  },
  body: new URLSearchParams({
   submitType: "login",
   req_data: reqDataHex,
   crypt_key_enc: cryptKeyEncB64,
   saveid_yn: "N"
  }).toString()
 });
 const loginCookie = parseSetCookie(loginRes.headers);
 const loginJson = await loginRes.json();
 if (loginJson.result_cd !== "OK") throw new Error("로그인 실패: " + loginJson.message);
 const cookie = [keyCookie, loginCookie].filter(Boolean).join("; ");
 return { cookie, ms: Math.round(performance.now() - t0) };
}
async function postAction(cookie, params) {
 const res = await fetch(`${GREENP_BASE}/greenp/prod/osung/osungProdJoborderListAction.php`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
  body: new URLSearchParams(params).toString()
 });
 return await res.json();
}
const SESSION_ID = "dashboard-instant-sync";
const SESSION_TTL_MS = 25 * 60 * 1e3;
async function loadCachedCookie(supabase) {
 try {
  const { data } = await supabase.from("greenp_session").select("cookie, created_at").eq("id", SESSION_ID).maybeSingle();
  if (!data?.cookie) return null;
  if (Date.now() - new Date(data.created_at).getTime() > SESSION_TTL_MS) return null;
  return data.cookie;
 } catch (_) {
  return null;
 }
}
async function saveCookie(supabase, cookie) {
 try {
  await supabase.from("greenp_session").upsert({ id: SESSION_ID, cookie, created_at: (new Date()).toISOString(), last_ok_at: (new Date()).toISOString(), use_count: 1 });
 } catch (_) {
 }
}
async function touchCookie(supabase) {
 try {
  const { data } = await supabase.from("greenp_session").select("use_count").eq("id", SESSION_ID).maybeSingle();
  await supabase.from("greenp_session").update({ last_ok_at: (new Date()).toISOString(), use_count: (data?.use_count || 0) + 1 }).eq("id", SESSION_ID);
 } catch (_) {
 }
}
async function clearCookie(supabase) {
 try {
  await supabase.from("greenp_session").delete().eq("id", SESSION_ID);
 } catch (_) {
 }
}
async function postActionSafe(cookie, params) {
 const res = await fetch(`${GREENP_BASE}/greenp/prod/osung/osungProdJoborderListAction.php`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
  body: new URLSearchParams(params).toString()
 });
 const text = await res.text();
 try {
  return JSON.parse(text);
 } catch (_) {
  return null;
 }
}
function toNum(v) {
 const n = parseFloat(String(v ?? "0").replace(/,/g, ""));
 return isNaN(n) ? 0 : n;
}
function parseLengthField(raw) {
 if (raw === null || raw === void 0) return { value: null, note: null };
 const s = String(raw).trim();
 if (s === "") return { value: null, note: null };
 const cleaned = s.replace(/,/g, "");
 if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
  return { value: Math.round(parseFloat(cleaned)), note: null };
 }
 const lead = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:m|M|미터)?\s*(?:[(\[]|$)/);
 if (lead) return { value: Math.round(parseFloat(lead[1])), note: s };
 return { value: null, note: s };
}
function numOrNull(v) {
 if (v === null || v === void 0 || v === "") return null;
 const n = Number(v);
 return isNaN(n) ? null : n;
}
function contentSig(p) {
 return JSON.stringify([
  String(p.productName ?? "").trim(),
  String(p.specification ?? "").trim(),
  p.length ?? null,
  Number(p.originalWeight ?? 0),
  Number(p.usedWeight ?? 0),
  String(p.processRule ?? "").trim(),
  numOrNull(p.unitPrice),
  numOrNull(p.amount)
 ]);
}
async function mapWithConcurrency(items, concurrency, fn) {
 const results = new Array(items.length);
 let idx = 0;
 async function worker() {
  while (idx < items.length) {
   const i = idx++;
   results[i] = await fn(items[i]);
  }
 }
 await Promise.all(new Array(Math.min(concurrency, items.length)).fill(0).map(worker));
 return results;
}
function todayKST() {
 const now = new Date();
 const kst = new Date(now.getTime() + 9 * 36e5);
 return kst.toISOString().slice(0, 10);
}
function dateMinus(date, days) {
 const d = new Date(date + "T00:00:00Z");
 d.setUTCDate(d.getUTCDate() - days);
 return d.toISOString().slice(0, 10);
}
function hDate(h, fallback) {
 const raw = String(h?.mdate ?? fallback).trim();
 if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
 return raw.slice(0, 10);
}
function dedupKey(mdate, mjunp, workType) {
 return `${mdate}|${mjunp}|${workType}`;
}
function erpStatusKey(mdate, mjunp, workType) {
 return `${mdate}|${mjunp}|${workType}`;
}
function family(workType) {
 const w = String(workType ?? "").toUpperCase();
 if (w.startsWith("SLITING")) return "SL";
 if (w === "LEVELLING") return "LV";
 return w;
}
function isCoilLike(productName) {
 const p = String(productName ?? "").trim();
 return p.length >= 6 && /\d/.test(p);
}
function coilKey(company, product) {
 return `${String(company ?? "").trim()}|${String(product ?? "").trim().toUpperCase()}`;
}
function normSpec(s) {
 return String(s ?? "").toUpperCase().replace(/\s+/g, "");
}
function dateStr(v) {
 if (v instanceof Date) return v.toISOString().slice(0, 10);
 return String(v ?? "").slice(0, 10);
}
async function fetchBoardRows(mysql, ids) {
 const m = new Map();
 const uniq = [...new Set(ids.filter((x) => Number.isFinite(x)))];
 if (uniq.length === 0) return m;
 const placeholders = uniq.map(() => "?").join(",");
 const res = await mysql.execute(
  `SELECT id, status, started_at, work_date, work_type, specification FROM erp_data WHERE id IN (${placeholders})`,
  uniq
 );
 for (const r of res.rows || []) {
  m.set(Number(r.id), {
   status: String(r.status ?? ""),
   started: r.started_at !== null && r.started_at !== void 0 && String(r.started_at) !== "",
   workDate: dateStr(r.work_date),
   workType: String(r.work_type ?? ""),
   spec: String(r.specification ?? "")
  });
 }
 return m;
}
function connectMysql() {
 if (!LEVELER_DB_PASS) throw new Error("LEVELER_DB_PASS 시크릿이 설정되어 있지 않습니다.");
 return new MysqlClient().connect({
  hostname: LEVELER_DB_HOST,
  port: LEVELER_DB_PORT,
  username: LEVELER_DB_USER,
  password: LEVELER_DB_PASS,
  db: LEVELER_DB_NAME,
  timeout: 1e4
 });
}
async function fetchDetail(cookie, h, date) {
 const [d1, d2] = await Promise.all([
  postAction(cookie, {
   submitType: "selectDetail1",
   sort_field: "",
   sort_asc: "",
   mid: "1001",
   selectMdate: String(h.mdate ?? date),
   selectMjunp: String(h.mjunp ?? "")
  }),
  postAction(cookie, {
   submitType: "selectDetail2",
   sort_field: "",
   sort_asc: "",
   mid: "1001",
   selectMdate: String(h.mdate ?? date),
   selectMjunp: String(h.mjunp ?? "")
  })
 ]);
 const rows = (d1.data || []).filter((r) => r && (String(r.spum ?? "").trim() || String(r.sspec ?? "").trim()));
 const w = (r) => Math.max(toNum(r.sweight) ?? 0, toNum(r.sweightw) ?? 0);
 const specRows = rows.filter((r) => String(r.sspec ?? "").trim());
 const pool = specRows.length > 0 ? specRows : rows;
 const item = pool.length > 0 ? pool.reduce((a, b) => w(b) > w(a) ? b : a) : {};
 const subItems = rows.filter((r) => r !== item && String(r.spum ?? "").trim()).map((r) => {
  const kg = w(r);
  return `${String(r.spum).trim()}${kg > 0 ? " " + Math.round(kg * 100) / 100 + "kg" : ""}`;
 });
 const sizeRows = d2.data || [];
 const ruleParts = sizeRows.map((r) => String(r.sdesc ?? "").trim()).filter(Boolean);
 const processRule = ruleParts.join(", ");
 void subItems;
 const lengthParsed = parseLengthField(item.smeter);
 return { item, processRule, lengthParsed };
}
Deno.serve(async (req) => {
 const url = new URL(req.url);
 const date = url.searchParams.get("date") || todayKST();
 const commit = url.searchParams.get("commit") === "true";
 const seedOnly = url.searchParams.get("seedOnly") === "true";
 const limit = parseInt(url.searchParams.get("limit") || "1000", 10);
 const supabaseUrl = Deno.env.get("SUPABASE_URL");
 const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 const supabase = createClient(supabaseUrl, serviceKey);
 const timings = {};
 const t0 = performance.now();
 const result = { version: "v17", date, catchupFrom: dateMinus(date, CATCHUP_DAYS), commit, seedOnly, mode: seedOnly ? "seed-only" : commit ? "LIVE-WRITE" : "dry-run" };
 try {
  const listParams = {
   submitType: "select",
   sort_field: "",
   sort_asc: "",
   mid: "1001",
   uid: "5",
   sh_value: "",
   sh_value2: "",
   sh_date_fr: dateMinus(date, CATCHUP_DAYS),
   sh_date_to: date,
   gubunChk1: "y",
   gubunChk2: "y",
   gubunChk3: "y"
  };
  const listT0 = performance.now();
  let cookie = await loadCachedCookie(supabase) || "";
  let listJson = null;
  result.session = "fresh-login";
  if (cookie) {
   listJson = await postActionSafe(cookie, listParams);
   if (listJson && listJson.result_cd === "OK") {
    result.session = "reused";
    timings.loginMs = 0;
    await touchCookie(supabase);
   } else {
    listJson = null;
    result.session = "reuse-failed→re-login";
    await clearCookie(supabase);
   }
  }
  if (!listJson) {
   const lg = await greenpLogin();
   cookie = lg.cookie;
   timings.loginMs = lg.ms;
   listJson = await postActionSafe(cookie, listParams);
   if (!listJson) throw new Error("그린ERP 목록 응답이 JSON이 아님(HTML) — 차단/점검 가능성");
   if (listJson.result_cd === "OK") await saveCookie(supabase, cookie);
  }
  timings.listMs = Math.round(performance.now() - listT0);
  const allHeaders = (listJson.data || []).slice(0, limit);
  result.headerCount = allHeaders.length;
  const listTotal = parseInt(String(listJson.totalRecord ?? allHeaders.length), 10);
  const listComplete = listJson.result_cd === "OK" && (isNaN(listTotal) || allHeaders.length >= listTotal);
  result.listComplete = listComplete;
  if (!listComplete) result.listTotal = listTotal;
  const todayErpKeys = new Set(allHeaders.map((h) => erpStatusKey(hDate(h, date), String(h.mjunp), String(h.mgubun ?? ""))));
  const claimRecovery = { checked: 0, attached: 0, released: 0, errors: [] };
  if (commit && !seedOnly) {
   try {
    const staleBefore = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
    const { data: claims, error: claimErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, work_type, company_name, product_name").eq("seeded", false).is("dashboard_erp_id", null).is("retired_at", null).gte("mdate", dateMinus(date, 3)).lt("synced_at", staleBefore);
    if (claimErr) throw new Error(claimErr.message);
    claimRecovery.checked = (claims || []).length;
    if (claims && claims.length > 0) {
     let mysql = null;
     try {
      mysql = await connectMysql();
      for (const c of claims) {
       let attachId = null;
       if (c.product_name) {
        const r = await mysql.execute(
         `SELECT id FROM erp_data WHERE work_date = ? AND company_name = ? AND product_name = ? AND work_type = ? ORDER BY id DESC LIMIT 5`,
         [c.mdate, c.company_name, c.product_name, c.work_type]
        );
        const ids = (r.rows || []).map((x) => Number(x.id));
        if (ids.length > 0) {
         const { data: used } = await supabase.from("dashboard_sync_log").select("dashboard_erp_id").in("dashboard_erp_id", ids);
         const usedSet = new Set((used || []).map((u) => Number(u.dashboard_erp_id)));
         attachId = ids.find((x) => !usedSet.has(x)) ?? null;
        }
       }
       if (attachId) {
        const { error } = await supabase.from("dashboard_sync_log").update({ dashboard_erp_id: attachId }).eq("id", c.id);
        if (error) claimRecovery.errors.push({ id: c.id, error: error.message });
        else claimRecovery.attached++;
       } else {
        const { error } = await supabase.from("dashboard_sync_log").delete().eq("id", c.id).is("dashboard_erp_id", null);
        if (error) claimRecovery.errors.push({ id: c.id, error: error.message });
        else claimRecovery.released++;
       }
      }
     } finally {
      if (mysql) {
       try {
        await mysql.close();
       } catch (_e) {
       }
      }
     }
    }
    claimRecovery.ok = true;
   } catch (e) {
    claimRecovery.ok = false;
    claimRecovery.error = String(e?.message || e);
   }
  }
  result.claimRecovery = claimRecovery;
  const { data: alreadySyncedRows, error: syncLogErr } = await supabase.from("dashboard_sync_log").select("mjunp, mdate, work_type").gte("mdate", dateMinus(date, CATCHUP_DAYS)).lte("mdate", date);
  if (syncLogErr) throw new Error("dashboard_sync_log 조회 실패: " + syncLogErr.message);
  const alreadySynced = new Set(
   (alreadySyncedRows || []).map((r) => dedupKey(String(r.mdate), String(r.mjunp), String(r.work_type ?? "")))
  );
  const newHeaders = allHeaders.filter((h) => !alreadySynced.has(dedupKey(hDate(h, date), String(h.mjunp), String(h.mgubun ?? ""))));
  result.lateHeaders = newHeaders.filter((h) => hDate(h, date) < date).map((h) => `${h.mdate}#${h.mjunp} ${h.mgubun}`);
  result.skippedAlreadySynced = allHeaders.length - newHeaders.length;
  result.newCount = newHeaders.length;
  if (seedOnly) {
   const seedRows = newHeaders.map((h) => ({
    mjunp: String(h.mjunp),
    mdate: hDate(h, date),
    board_date: hDate(h, date),
    work_type: String(h.mgubun ?? ""),
    company_name: h.mcomp ?? null,
    seeded: true
   }));
   if (seedRows.length > 0) {
    const { error } = await supabase.from("dashboard_sync_log").upsert(seedRows, { onConflict: "mjunp,mdate,work_type", ignoreDuplicates: true });
    if (error) throw new Error("seed upsert 실패: " + error.message);
   }
   result.seededCount = seedRows.length;
   timings.totalMs = Math.round(performance.now() - t0);
   result.timings = timings;
   result.ok = true;
   return new Response(JSON.stringify(result, null, 1), { headers: { "Content-Type": "application/json" } });
  }
  const priceKey = (joborderDate, joborderNo, workType) => `${joborderDate}|${joborderNo}|${workType}`;
  const priceMap = new Map();
  if (allHeaders.length > 0) {
   const mjunpList = [...new Set(allHeaders.map((h) => String(h.mjunp)))];
   const { data: detailRows, error: detailErr } = await supabase.from("greenp_joborder_detail").select("joborder_date, joborder_no, work_type, unit_price, amount").gte("joborder_date", dateMinus(date, CATCHUP_DAYS)).lte("joborder_date", date).in("joborder_no", mjunpList);
   if (detailErr) {
    result.priceLookupError = detailErr.message;
   } else {
    for (const r of detailRows || []) {
     priceMap.set(priceKey(String(r.joborder_date), String(r.joborder_no), String(r.work_type)), {
      unit_price: r.unit_price ?? null,
      amount: r.amount ?? null
     });
    }
   }
  }
  result.priceMatchedCount = 0;
  const levelingMergeT0 = performance.now();
  const levelingMerge = { checked: 0, matched: 0, merged: 0, ambiguous: 0, errors: [] };
  const mergedHeaderKeys = new Set();
  try {
   const levelingNewHeaders = newHeaders.filter((h) => String(h.mgubun ?? "") === "LEVELLING");
   levelingMerge.checked = levelingNewHeaders.length;
   if (levelingNewHeaders.length > 0) {
    const { data: recentLog, error: recentErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, work_type, dashboard_erp_id, company_name, product_name").eq("work_type", "LEVELLING").eq("seeded", false).is("retired_at", null).not("dashboard_erp_id", "is", null).gte("mdate", dateMinus(date, 3)).lte("mdate", date);
    if (recentErr) throw new Error("leveling merge 후보 조회 실패: " + recentErr.message);
    const candidatesByKey = new Map();
    for (const r of recentLog || []) {
     const key = `${r.company_name}|${r.product_name}`;
     const arr = candidatesByKey.get(key) || [];
     arr.push(r);
     candidatesByKey.set(key, arr);
    }
    if ((recentLog || []).length > 0) {
     let mysql = null;
     try {
      mysql = await connectMysql();
      const board = await fetchBoardRows(mysql, (recentLog || []).map((r) => Number(r.dashboard_erp_id)));
      for (const h of levelingNewHeaders) {
       const { item, processRule, lengthParsed } = await fetchDetail(cookie, h, date);
       const productName = (item.spum ?? "").toString().trim();
       const companyName = String(h.mcomp ?? "").trim();
       const specification = (item.sspec ?? "").toString().trim();
       if (!productName) continue;
       const key = `${companyName}|${productName}`;
       const sameCoil = (candidatesByKey.get(key) || []).filter((c) => String(c.mjunp) !== String(h.mjunp));
       const openCandidates = sameCoil.filter((c) => {
        const b = board.get(Number(c.dashboard_erp_id));
        if (!b) return false;
        if (b.status === "완료") return false;
        if (specification && b.spec && b.spec !== specification) return false;
        return true;
       });
       if (openCandidates.length === 0) continue;
       if (openCandidates.length > 1) {
        levelingMerge.ambiguous++;
        continue;
       }
       const target = openCandidates[0];
       levelingMerge.matched++;
       const matched = priceMap.get(priceKey(hDate(h, date), String(h.mjunp), String(h.mgubun)));
       const mergePayload = {
        workDate: h.mdate,
        companyName: h.mcomp,
        workType: h.mgubun,
        productName,
        specification: item.sspec ?? null,
        length: lengthParsed.value,
        originalWeight: toNum(item.sweightw),
        usedWeight: toNum(item.sweight),
        unitPrice: matched?.unit_price ?? null,
        amount: matched?.amount ?? null,
        processRule: processRule || null
       };
       mergedHeaderKeys.add(dedupKey(hDate(h, date), String(h.mjunp), String(h.mgubun ?? "")));
       result.levelingMergeCandidates = result.levelingMergeCandidates || [];
       result.levelingMergeCandidates.push({
        from_mjunp: target.mjunp,
        from_mdate: target.mdate,
        to_mjunp: h.mjunp,
        to_mdate: h.mdate,
        company_name: companyName,
        product_name: productName,
        dashboard_erp_id: target.dashboard_erp_id
       });
       if (!commit) continue;
       try {
        await mysql.execute(
         `UPDATE erp_data SET company_name=?, product_name=?, specification=?, length=?, original_weight=?, used_weight=?, unit_price=COALESCE(?, unit_price), amount=COALESCE(?, amount), process_rule=?, work_date=? WHERE id=?`,
         [
          mergePayload.companyName,
          mergePayload.productName,
          mergePayload.specification,
          mergePayload.length,
          mergePayload.originalWeight,
          mergePayload.usedWeight,
          mergePayload.unitPrice,
          mergePayload.amount,
          mergePayload.processRule,
          mergePayload.workDate,
          target.dashboard_erp_id
         ]
        );
        const { error: upsertErr } = await supabase.from("dashboard_sync_log").upsert({
         mjunp: String(h.mjunp),
         mdate: hDate(h, date),
         board_date: hDate(h, date),
         work_type: String(h.mgubun ?? ""),
         dashboard_erp_id: target.dashboard_erp_id,
         company_name: mergePayload.companyName,
         product_name: mergePayload.productName,
         content_sig: contentSig(mergePayload),
         seeded: false
        }, { onConflict: "mjunp,mdate,work_type" });
        if (upsertErr) levelingMerge.errors.push({ mjunp: h.mjunp, stage: "log_upsert", error: upsertErr.message });
        else levelingMerge.merged++;
       } catch (e) {
        levelingMerge.errors.push({ mjunp: h.mjunp, error: String(e?.message || e) });
       }
      }
     } finally {
      if (mysql) {
       try {
        await mysql.close();
       } catch (_e) {
       }
      }
     }
    }
   }
   levelingMerge.ok = true;
  } catch (e) {
   levelingMerge.ok = false;
   levelingMerge.error = String(e?.message || e);
  }
  timings.levelingMergeMs = Math.round(performance.now() - levelingMergeT0);
  result.levelingMerge = levelingMerge;
  const newHeadersToInsert = newHeaders.filter((h) => !mergedHeaderKeys.has(dedupKey(hDate(h, date), String(h.mjunp), String(h.mgubun ?? ""))));
  const detailT0 = performance.now();
  const payloads = await mapWithConcurrency(newHeadersToInsert, 3, async (h) => {
   const { item, processRule, lengthParsed } = await fetchDetail(cookie, h, date);
   const matched = priceMap.get(priceKey(hDate(h, date), String(h.mjunp), String(h.mgubun)));
   return {
    _source: { mjunp: String(h.mjunp), mdate: hDate(h, date), workType: String(h.mgubun ?? "") },
    payload: {
     workDate: h.mdate,
     companyName: h.mcomp,
     workType: h.mgubun,
     productName: item.spum ?? null,
     specification: item.sspec ?? null,
     length: lengthParsed.value,
     originalWeight: toNum(item.sweightw),
     usedWeight: toNum(item.sweight),
     unitPrice: matched?.unit_price ?? null,
     amount: matched?.amount ?? null,
     processRule: processRule || null
    },
    _priceMatched: !!matched
   };
  });
  timings.detailMs = Math.round(performance.now() - detailT0);
  result.payloads = payloads;
  result.priceMatchedCount = payloads.filter((p) => p._priceMatched).length;
  const adoptT0 = performance.now();
  const adopt = { checked: 0, adopted: 0, parkedExtra: 0, warnings: [], errors: [], candidates: [] };
  const adoptedSources = new Set();
  try {
   const slPayloads = payloads.filter(
    (p) => family(p._source.workType) === "SL" && isCoilLike(p.payload.productName) && String(p.payload.companyName ?? "").trim() !== ""
   );
   adopt.checked = slPayloads.length;
   if (slPayloads.length > 0) {
    const names = [...new Set(slPayloads.map((p) => String(p.payload.productName).trim()))];
    const { data: logs, error: logErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, board_date, work_type, dashboard_erp_id, company_name, product_name").eq("seeded", false).is("retired_at", null).not("dashboard_erp_id", "is", null).gte("mdate", dateMinus(date, ADOPT_WINDOW_DAYS)).lte("mdate", date).in("product_name", names);
    if (logErr) throw new Error("adopt 후보 조회 실패: " + logErr.message);
    const byCoil = new Map();
    for (const l of logs || []) {
     if (family(l.work_type) !== "SL") continue;
     const k = coilKey(l.company_name, l.product_name);
     const arr = byCoil.get(k) || [];
     arr.push(l);
     byCoil.set(k, arr);
    }
    if ((logs || []).length > 0) {
     let mysql = null;
     try {
      mysql = await connectMysql();
      const board = await fetchBoardRows(mysql, (logs || []).map((l) => Number(l.dashboard_erp_id)));
      for (const p of slPayloads) {
       const src = p._source;
       const cands = (byCoil.get(coilKey(p.payload.companyName, p.payload.productName)) || []).filter((c) => {
        if (String(c.mdate) === src.mdate && String(c.mjunp) === src.mjunp && String(c.work_type) === src.workType) return false;
        const stale = String(c.mdate) < date || listComplete && !todayErpKeys.has(erpStatusKey(String(c.mdate), String(c.mjunp), String(c.work_type)));
        if (!stale) return false;
        const b = board.get(Number(c.dashboard_erp_id));
        if (!b) return false;
        if (b.status === "완료") return false;
        if (p.payload.specification && b.spec && normSpec(b.spec) !== normSpec(p.payload.specification)) return false;
        return true;
       });
       if (cands.length === 0) continue;
       cands.sort((a, b) => Number(b.dashboard_erp_id) - Number(a.dashboard_erp_id));
       const target = cands[0];
       const extras = cands.slice(1);
       adoptedSources.add(erpStatusKey(src.mdate, src.mjunp, src.workType));
       adopt.candidates.push({
        to: `${src.mdate}#${src.mjunp} ${src.workType}`,
        product_name: p.payload.productName,
        adopt_erp_id: target.dashboard_erp_id,
        from: `${target.mdate}#${target.mjunp} ${target.work_type}`,
        extras: extras.map((x) => ({ erp_id: x.dashboard_erp_id, from: `${x.mdate}#${x.mjunp} ${x.work_type}` }))
       });
       if (!commit) continue;
       try {
        const { data: ins, error: insErr } = await supabase.from("dashboard_sync_log").insert({
         mjunp: src.mjunp,
         mdate: src.mdate,
         board_date: date,
         work_type: src.workType,
         dashboard_erp_id: target.dashboard_erp_id,
         company_name: p.payload.companyName,
         product_name: p.payload.productName,
         content_sig: contentSig(p.payload),
         seeded: false
        }).select("id").single();
        if (insErr) {
         if (insErr.code === "23505") continue;
         throw new Error("adopt 로그 선점 실패: " + insErr.message);
        }
        await mysql.execute(
         `UPDATE erp_data SET work_type=?, work_date=?, company_name=?, product_name=?, specification=?, length=?, original_weight=?, used_weight=?, unit_price=COALESCE(?, unit_price), amount=COALESCE(?, amount), process_rule=? WHERE id=?`,
         [
          src.workType,
          date,
          p.payload.companyName,
          p.payload.productName,
          p.payload.specification,
          p.payload.length,
          p.payload.originalWeight,
          p.payload.usedWeight,
          p.payload.unitPrice,
          p.payload.amount,
          p.payload.processRule,
          target.dashboard_erp_id
         ]
        );
        const nowIso = (new Date()).toISOString();
        await supabase.from("dashboard_sync_log").update({
         retired_at: nowIso,
         retired_reason: "adopted_by_new_joborder",
         superseded_by: ins.id,
         board_date: date
        }).eq("id", target.id);
        adopt.adopted++;
        for (const x of extras) {
         const b = board.get(Number(x.dashboard_erp_id));
         if (b.status === "준비" && !b.started && String(x.mdate) < date) {
          await mysql.execute(`UPDATE erp_data SET work_date = ? WHERE id = ?`, [x.mdate, x.dashboard_erp_id]);
          await supabase.from("dashboard_sync_log").update({
           retired_at: nowIso,
           retired_reason: "duplicate_parked",
           superseded_by: ins.id,
           board_date: x.mdate
          }).eq("id", x.id);
          adopt.parkedExtra++;
         } else {
          adopt.warnings.push({ product_name: p.payload.productName, erp_id: x.dashboard_erp_id, status: b.status, note: "같은 코일의 열린 행이 더 있음(시작됨 또는 오늘 날짜) — 사람이 확인" });
         }
        }
       } catch (e) {
        adopt.errors.push({ mjunp: src.mjunp, work_type: src.workType, error: String(e?.message || e) });
        adoptedSources.delete(erpStatusKey(src.mdate, src.mjunp, src.workType));
       }
      }
     } finally {
      if (mysql) {
       try {
        await mysql.close();
       } catch (_e) {
       }
      }
     }
    }
   }
   adopt.ok = true;
  } catch (e) {
   adopt.ok = false;
   adopt.error = String(e?.message || e);
  }
  timings.adoptMs = Math.round(performance.now() - adoptT0);
  result.adopt = adopt;
  if (commit) {
   const commitT0 = performance.now();
   const postResults = [];
   for (const p of payloads) {
    const src = p._source;
    if (adoptedSources.has(erpStatusKey(src.mdate, src.mjunp, src.workType))) continue;
    const { data: claim, error: claimErr } = await supabase.from("dashboard_sync_log").insert({
     mjunp: src.mjunp,
     mdate: src.mdate,
     board_date: src.mdate,
     work_type: src.workType,
     dashboard_erp_id: null,
     company_name: p.payload.companyName,
     product_name: p.payload.productName,
     seeded: false
    }).select("id").single();
    if (claimErr) {
     postResults.push({ source: src, skipped: claimErr.code === "23505" ? "already_claimed" : "claim_failed", error: claimErr.message });
     continue;
    }
    let res = null;
    let body = null;
    try {
     res = await fetch(`${DASHBOARD_BASE}/api/erp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(p.payload)
     });
     try {
      body = await res.json();
     } catch (_e) {
     }
    } catch (e) {
     postResults.push({ source: src, status: 0, error: String(e?.message || e) });
     continue;
    }
    postResults.push({ source: src, status: res.status, body });
    if (res.status >= 200 && res.status < 300) {
     if (body?.id) {
      const { error } = await supabase.from("dashboard_sync_log").update({
       dashboard_erp_id: body.id,
       content_sig: contentSig(p.payload)
      }).eq("id", claim.id);
      if (error) postResults.push({ source: src, stage: "log_update", error: error.message });
     }
    } else {
     await supabase.from("dashboard_sync_log").delete().eq("id", claim.id).is("dashboard_erp_id", null);
    }
   }
   timings.commitMs = Math.round(performance.now() - commitT0);
   result.commitResults = postResults;
  }
  const contentSyncT0 = performance.now();
  const contentSync = { checked: 0, changed: 0, updated: 0, recreated: 0, errors: [] };
  try {
   const { data: syncedRows, error: syncedErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, board_date, work_type, dashboard_erp_id, company_name, product_name, content_sig").or(`mdate.eq.${date},board_date.eq.${date}`).eq("seeded", false).is("retired_at", null).not("dashboard_erp_id", "is", null);
   if (syncedErr) throw new Error("content-sync 대상 조회 실패: " + syncedErr.message);
   const syncedMap = new Map();
   for (const r of syncedRows || []) {
    syncedMap.set(dedupKey(String(r.mdate), String(r.mjunp), String(r.work_type ?? "")), r);
   }
   const rolledTick = (new Date()).getUTCMinutes() % ROLLED_CONTENT_EVERY_MIN === 0;
   const existingHeaders = allHeaders.filter((h) => {
    if (!syncedMap.has(dedupKey(hDate(h, date), String(h.mjunp), String(h.mgubun ?? "")))) return false;
    return hDate(h, date) === date || rolledTick;
   });
   contentSync.checked = existingHeaders.length;
   contentSync.rolledTick = rolledTick;
   const contentCandidates = await mapWithConcurrency(existingHeaders, 3, async (h) => {
    const logRow = syncedMap.get(dedupKey(hDate(h, date), String(h.mjunp), String(h.mgubun ?? "")));
    const { item, processRule, lengthParsed } = await fetchDetail(cookie, h, date);
    const currentProductName = (item.spum ?? "").toString().trim() || null;
    if (!currentProductName) return null;
    const matched = priceMap.get(priceKey(hDate(h, date), String(h.mjunp), String(h.mgubun)));
    const payload = {
     workDate: h.mdate,
     companyName: h.mcomp,
     workType: h.mgubun,
     productName: currentProductName,
     specification: item.sspec ?? null,
     length: lengthParsed.value,
     originalWeight: toNum(item.sweightw),
     usedWeight: toNum(item.sweight),
     unitPrice: matched?.unit_price ?? null,
     amount: matched?.amount ?? null,
     processRule: processRule || null
    };
    const sig = contentSig(payload);
    if (logRow.content_sig && logRow.content_sig === sig) return null;
    return { logRow, payload, sig };
   });
   const changed = contentCandidates.filter((c) => !!c);
   contentSync.changed = changed.length;
   result.contentChangedCandidates = changed.map((c) => ({
    mjunp: c.logRow.mjunp,
    mdate: c.logRow.mdate,
    work_type: c.logRow.work_type,
    from: c.logRow.product_name,
    to: c.payload.productName,
    processRule: c.payload.processRule,
    unitPrice: c.payload.unitPrice,
    amount: c.payload.amount,
    firstSig: !c.logRow.content_sig,
    dashboard_erp_id: c.logRow.dashboard_erp_id
   }));
   if (commit && changed.length > 0) {
    let mysql = null;
    try {
     mysql = await connectMysql();
     for (const c of changed) {
      try {
       const existRes = await mysql.execute(`SELECT id FROM erp_data WHERE id = ?`, [c.logRow.dashboard_erp_id]);
       const rowExists = (existRes.rows || []).length > 0;
       const isRolled = String(c.logRow.mdate) !== date;
       if (!rowExists && isRolled) {
        contentSync.errors.push({ mjunp: c.logRow.mjunp, mdate: c.logRow.mdate, stage: "rolled_row_missing", note: "대시보드 줄 없음 — 재생성 안 함" });
        continue;
       }
       if (rowExists) {
        await mysql.execute(
         `UPDATE erp_data SET company_name=?, product_name=?, specification=?, length=?, original_weight=?, used_weight=?, unit_price=COALESCE(?, unit_price), amount=COALESCE(?, amount), process_rule=? WHERE id=?`,
         [
          c.payload.companyName,
          c.payload.productName,
          c.payload.specification,
          c.payload.length,
          c.payload.originalWeight,
          c.payload.usedWeight,
          c.payload.unitPrice,
          c.payload.amount,
          c.payload.processRule,
          c.logRow.dashboard_erp_id
         ]
        );
        const { error: updErr } = await supabase.from("dashboard_sync_log").update({ product_name: c.payload.productName, company_name: c.payload.companyName, content_sig: c.sig, synced_at: (new Date()).toISOString() }).eq("id", c.logRow.id);
        if (updErr) contentSync.errors.push({ mjunp: c.logRow.mjunp, stage: "log_update", error: updErr.message });
        else contentSync.updated++;
       } else {
        const postRes = await fetch(`${DASHBOARD_BASE}/api/erp`, {
         method: "POST",
         headers: { "Content-Type": "application/json" },
         body: JSON.stringify(c.payload)
        });
        let body = null;
        try {
         body = await postRes.json();
        } catch (_e) {
        }
        if (postRes.status >= 200 && postRes.status < 300 && body?.id) {
         const { error: updErr } = await supabase.from("dashboard_sync_log").update({
          dashboard_erp_id: body.id,
          product_name: c.payload.productName,
          company_name: c.payload.companyName,
          content_sig: c.sig,
          synced_at: (new Date()).toISOString()
         }).eq("id", c.logRow.id);
         if (updErr) contentSync.errors.push({ mjunp: c.logRow.mjunp, stage: "log_update_recreate", error: updErr.message });
         else contentSync.recreated++;
        } else {
         contentSync.errors.push({ mjunp: c.logRow.mjunp, stage: "recreate_post", status: postRes.status, body });
        }
       }
      } catch (e) {
       contentSync.errors.push({ mjunp: c.logRow.mjunp, error: String(e?.message || e) });
      }
     }
    } finally {
     if (mysql) {
      try {
       await mysql.close();
      } catch (_e) {
      }
     }
    }
   }
   contentSync.ok = true;
  } catch (e) {
   contentSync.ok = false;
   contentSync.error = String(e?.message || e);
  }
  timings.contentSyncMs = Math.round(performance.now() - contentSyncT0);
  result.contentSync = contentSync;
  const rolloverT0 = performance.now();
  const rollover = {
   checked: 0,
   stillOpen: 0,
   alreadyDoneOnBoard: 0,
   missingOnBoard: 0,
   supersededToday: 0,
   updated: 0,
   skippedNoErpRow: 0,
   errors: []
  };
  try {
   const { data: candidates, error: candErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, board_date, work_type, dashboard_erp_id, company_name, product_name").eq("seeded", false).is("retired_at", null).not("dashboard_erp_id", "is", null).lt("board_date", date);
   if (candErr) throw new Error("rollover 후보 조회 실패: " + candErr.message);
   rollover.checked = (candidates || []).length;
   let toRoll = [];
   if (candidates && candidates.length > 0) {
    const origDates = [...new Set(candidates.map((c) => c.mdate))];
    const { data: joborderRows, error: joErr } = await supabase.from("greenp_joborders").select("joborder_no, joborder_date, work_type, status_code").in("joborder_date", origDates);
    if (joErr) throw new Error("greenp_joborders 조회 실패: " + joErr.message);
    const statusMap = new Map();
    for (const r of joborderRows || []) {
     statusMap.set(erpStatusKey(String(r.joborder_date), String(r.joborder_no), String(r.work_type)), String(r.status_code));
    }
    const { data: todayLogs } = await supabase.from("dashboard_sync_log").select("id, company_name, product_name, work_type").eq("mdate", date).eq("seeded", false).is("retired_at", null);
    const todayCoil = new Map();
    for (const t of todayLogs || []) {
     if (family(t.work_type) === "SL" && isCoilLike(t.product_name)) todayCoil.set(coilKey(t.company_name, t.product_name), t.id);
    }
    const erpOpen = [];
    const superseded = [];
    for (const c of candidates) {
     const key = erpStatusKey(String(c.mdate), String(c.mjunp), String(c.work_type));
     const statusCode = statusMap.get(key);
     if (statusCode === void 0) {
      rollover.skippedNoErpRow++;
      continue;
     }
     if (statusCode === "3") continue;
     if (family(c.work_type) === "SL" && isCoilLike(c.product_name) && todayCoil.has(coilKey(c.company_name, c.product_name))) {
      superseded.push({ ...c, supersededBy: todayCoil.get(coilKey(c.company_name, c.product_name)) });
      continue;
     }
     erpOpen.push(c);
    }
    rollover.stillOpen = erpOpen.length;
    rollover.supersededToday = superseded.length;
    if (superseded.length > 0) {
     result.rolloverSuperseded = superseded.map((c) => ({ mjunp: c.mjunp, mdate: c.mdate, work_type: c.work_type, product_name: c.product_name, dashboard_erp_id: c.dashboard_erp_id }));
    }
    if (erpOpen.length > 0) {
     let mysql = null;
     try {
      mysql = await connectMysql();
      const boardRows = await fetchBoardRows(mysql, erpOpen.map((c) => Number(c.dashboard_erp_id)));
      const boardStatus = new Map();
      for (const [id, r] of boardRows) boardStatus.set(id, r.status);
      const alreadyDoneOnBoard = [];
      const missingOnBoard = [];
      for (const c of erpOpen) {
       const erpId = Number(c.dashboard_erp_id);
       if (!boardStatus.has(erpId)) missingOnBoard.push(c);
       else if (boardStatus.get(erpId) === "완료") alreadyDoneOnBoard.push(c);
       else toRoll.push(c);
      }
      rollover.alreadyDoneOnBoard = alreadyDoneOnBoard.length;
      rollover.missingOnBoard = missingOnBoard.length;
      if (missingOnBoard.length > 0) {
       result.rolloverMissingOnBoard = missingOnBoard.map((c) => ({
        mjunp: c.mjunp,
        mdate: c.mdate,
        work_type: c.work_type,
        dashboard_erp_id: c.dashboard_erp_id
       }));
      }
      if (commit) {
       for (const c of toRoll) {
        try {
         await mysql.execute(`UPDATE erp_data SET work_date = ? WHERE id = ?`, [date, c.dashboard_erp_id]);
         const { error: updErr } = await supabase.from("dashboard_sync_log").update({ board_date: date, last_rolled_at: (new Date()).toISOString() }).eq("id", c.id);
         if (updErr) rollover.errors.push({ id: c.id, mjunp: c.mjunp, stage: "dashboard_sync_log_update", error: updErr.message });
         else rollover.updated++;
        } catch (e) {
         rollover.errors.push({ id: c.id, mjunp: c.mjunp, error: String(e?.message || e) });
        }
       }
       for (const c of alreadyDoneOnBoard) {
        const actual = boardRows.get(Number(c.dashboard_erp_id))?.workDate;
        if (!actual || actual === String(c.board_date)) continue;
        const { error: updErr } = await supabase.from("dashboard_sync_log").update({ board_date: actual }).eq("id", c.id);
        if (updErr) rollover.errors.push({ id: c.id, mjunp: c.mjunp, stage: "board_date_update", error: updErr.message });
       }
       for (const c of missingOnBoard) {
        const { error: updErr } = await supabase.from("dashboard_sync_log").update({ board_date: date }).eq("id", c.id);
        if (updErr) rollover.errors.push({ id: c.id, mjunp: c.mjunp, stage: "board_date_update", error: updErr.message });
       }
      }
     } finally {
      if (mysql) {
       try {
        await mysql.close();
       } catch (_e) {
       }
      }
     }
    }
    if (commit && superseded.length > 0) {
     let mysql = null;
     try {
      mysql = await connectMysql();
      const board = await fetchBoardRows(mysql, superseded.map((c) => Number(c.dashboard_erp_id)));
      for (const c of superseded) {
       const b = board.get(Number(c.dashboard_erp_id));
       let parkedTo = null;
       if (b && b.workDate === date && b.status === "준비" && !b.started && String(c.mdate) < date) {
        await mysql.execute(`UPDATE erp_data SET work_date = ? WHERE id = ?`, [c.mdate, c.dashboard_erp_id]);
        parkedTo = String(c.mdate);
       } else if (b && b.workDate === date && b.status !== "완료") {
        rollover.errors.push({ id: c.id, mjunp: c.mjunp, stage: "superseded_on_board", note: "오늘 보드에 남아 있으나 자동 정리 불가(시작됨 등)", dashboard_erp_id: c.dashboard_erp_id });
       }
       const { error: updErr } = await supabase.from("dashboard_sync_log").update({
        retired_at: (new Date()).toISOString(),
        retired_reason: "superseded_before_rollover",
        superseded_by: c.supersededBy,
        ...parkedTo ? { board_date: parkedTo } : {}
       }).eq("id", c.id);
       if (updErr) rollover.errors.push({ id: c.id, mjunp: c.mjunp, stage: "retire_superseded", error: updErr.message });
      }
     } finally {
      if (mysql) {
       try {
        await mysql.close();
       } catch (_e) {
       }
      }
     }
    }
   }
   result.rolloverCandidates = toRoll.map((c) => ({ mjunp: c.mjunp, mdate: c.mdate, work_type: c.work_type, company_name: c.company_name, product_name: c.product_name }));
   rollover.ok = true;
  } catch (e) {
   rollover.ok = false;
   rollover.error = String(e?.message || e);
  }
  timings.rolloverMs = Math.round(performance.now() - rolloverT0);
  result.rollover = rollover;
  const healT0 = performance.now();
  const heal = { groups: 0, parked: 0, warnings: [], errors: [], actions: [] };
  try {
   const { data: boardLogs, error: blErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, board_date, work_type, dashboard_erp_id, company_name, product_name").eq("seeded", false).is("retired_at", null).not("dashboard_erp_id", "is", null).eq("board_date", date);
   if (blErr) throw new Error("heal 대상 조회 실패: " + blErr.message);
   const groups = new Map();
   for (const l of boardLogs || []) {
    if (family(l.work_type) !== "SL" || !isCoilLike(l.product_name)) continue;
    const k = coilKey(l.company_name, l.product_name);
    const arr = groups.get(k) || [];
    arr.push(l);
    groups.set(k, arr);
   }
   const multi = [...groups.values()].filter((g) => new Set(g.map((x) => Number(x.dashboard_erp_id))).size > 1);
   heal.groups = multi.length;
   if (multi.length > 0 && !listComplete) {
    heal.skipped = "그린ERP 목록 응답이 잘림 — 이번 실행은 정리 보류";
   } else if (multi.length > 0) {
    let mysql = null;
    try {
     mysql = await connectMysql();
     const board = await fetchBoardRows(mysql, multi.flat().map((x) => Number(x.dashboard_erp_id)));
     for (const g of multi) {
      const seen = new Set();
      const onBoard = g.filter((x) => {
       const id = Number(x.dashboard_erp_id);
       if (seen.has(id)) return false;
       seen.add(id);
       const b = board.get(id);
       return !!b && b.workDate === date;
      });
      if (onBoard.length < 2) continue;
      const live = onBoard.filter((x) => String(x.mdate) === date && todayErpKeys.has(erpStatusKey(String(x.mdate), String(x.mjunp), String(x.work_type))));
      if (live.length > 1) {
       heal.warnings.push({ product_name: g[0].product_name, note: "오늘 ERP에 같은 코일 작업지시서가 2개 이상 살아 있음 — 사무실 확인 필요", erp_ids: live.map((x) => x.dashboard_erp_id) });
       continue;
      }
      const keep = live[0] ?? onBoard.slice().sort((a, b) => Number(b.dashboard_erp_id) - Number(a.dashboard_erp_id))[0];
      const open = onBoard.filter((x) => board.get(Number(x.dashboard_erp_id)).status !== "완료");
      for (const o of open) {
       if (o === keep) continue;
       const b = board.get(Number(o.dashboard_erp_id));
       const canPark = b.status === "준비" && !b.started && String(o.mdate) < date;
       const action = { product_name: o.product_name, keep_erp_id: keep.dashboard_erp_id, other_erp_id: o.dashboard_erp_id, other_from: `${o.mdate}#${o.mjunp} ${o.work_type}`, parkTo: canPark ? o.mdate : null };
       heal.actions.push(action);
       if (!canPark) {
        heal.warnings.push({ ...action, status: b.status, started: b.started, note: "자동 정리 불가(시작됨·오늘 날짜 등) — 사람이 확인" });
        continue;
       }
       if (!commit) continue;
       try {
        await mysql.execute(`UPDATE erp_data SET work_date = ? WHERE id = ?`, [o.mdate, o.dashboard_erp_id]);
        const { error: updErr } = await supabase.from("dashboard_sync_log").update({
         retired_at: (new Date()).toISOString(),
         retired_reason: "duplicate_parked",
         superseded_by: keep.id,
         board_date: o.mdate
        }).eq("id", o.id);
        if (updErr) heal.errors.push({ id: o.id, error: updErr.message });
        else heal.parked++;
       } catch (e) {
        heal.errors.push({ id: o.id, error: String(e?.message || e) });
       }
      }
     }
    } finally {
     if (mysql) {
      try {
       await mysql.close();
      } catch (_e) {
      }
     }
    }
   }
   heal.ok = true;
  } catch (e) {
   heal.ok = false;
   heal.error = String(e?.message || e);
  }
  timings.healMs = Math.round(performance.now() - healT0);
  result.heal = heal;
  const orphanT0 = performance.now();
  const orphan = { watched: 0, missing: 0, newlyMissing: 0, reappeared: 0, massWarning: false, errors: [] };
  try {
   if (allHeaders.length === 0 || !listComplete) {
    orphan.skipped = allHeaders.length === 0 ? "그린ERP 목록이 비어 있음 — 조회 이상일 수 있어 판단 보류" : "그린ERP 목록 응답이 잘림 — 판단 보류";
   } else {
    const { data: watchLogs, error: wErr } = await supabase.from("dashboard_sync_log").select("id, mjunp, mdate, work_type, dashboard_erp_id, company_name, product_name").eq("seeded", false).is("retired_at", null).not("dashboard_erp_id", "is", null).gte("mdate", dateMinus(date, CATCHUP_DAYS)).lte("mdate", date);
    if (wErr) throw new Error("삭제 감시 대상 조회 실패: " + wErr.message);
    orphan.watched = (watchLogs || []).length;
    const liveMissing = (watchLogs || []).filter((l) => !todayErpKeys.has(erpStatusKey(String(l.mdate), String(l.mjunp), String(l.work_type))));
    let missingLogs = liveMissing;
    if (liveMissing.length > 0) {
     const { data: mirrorRows, error: mErr } = await supabase.from("greenp_joborders").select("joborder_no, joborder_date, work_type").gte("joborder_date", dateMinus(date, CATCHUP_DAYS)).lte("joborder_date", date);
     if (mErr) throw new Error("미러 확인 실패: " + mErr.message);
     const mirrorKeys = new Set((mirrorRows || []).map((r) => erpStatusKey(String(r.joborder_date), String(r.joborder_no), String(r.work_type))));
     missingLogs = liveMissing.filter((l) => !mirrorKeys.has(erpStatusKey(String(l.mdate), String(l.mjunp), String(l.work_type))));
     orphan.mirrorDisagree = liveMissing.length - missingLogs.length;
    }
    const presentIds = (watchLogs || []).filter((l) => todayErpKeys.has(erpStatusKey(String(l.mdate), String(l.mjunp), String(l.work_type)))).map((l) => l.id);
    orphan.missing = missingLogs.length;
    result.orphanMissing = missingLogs.map((l) => ({ log_id: l.id, key: `${l.mdate}#${l.mjunp} ${l.work_type}`, erp_id: l.dashboard_erp_id, product_name: l.product_name }));
    if (!commit) {
     orphan.skipped = "dry-run(기록 안 함)";
     throw new Error("__dry__");
    }
    if (presentIds.length > 0) {
     const { data: re, error: reErr } = await supabase.from("dashboard_sync_orphans").update({ resolved_at: (new Date()).toISOString(), resolution: "reappeared" }).in("log_id", presentIds).is("resolved_at", null).select("id");
     if (reErr) orphan.errors.push({ stage: "resolve", error: reErr.message });
     else orphan.reappeared = (re || []).length;
    }
    if (missingLogs.length > 0) {
     const { data: existing } = await supabase.from("dashboard_sync_orphans").select("id, log_id, miss_count, resolved_at").in("log_id", missingLogs.map((l) => l.id));
     const byLog = new Map();
     for (const e of existing || []) byLog.set(Number(e.log_id), e);
     let board = new Map();
     let mysql = null;
     try {
      mysql = await connectMysql();
      board = await fetchBoardRows(mysql, missingLogs.map((l) => Number(l.dashboard_erp_id)));
     } finally {
      if (mysql) {
       try {
        await mysql.close();
       } catch (_e) {
       }
      }
     }
     const nowIso = (new Date()).toISOString();
     for (const l of missingLogs) {
      const b = board.get(Number(l.dashboard_erp_id));
      const boardFields = {
       board_status: b ? b.status : "없음",
       board_work_date: b ? b.workDate : null,
       board_started: b ? b.started : null
      };
      const e = byLog.get(Number(l.id));
      if (!e) {
       orphan.newlyMissing++;
       const { error } = await supabase.from("dashboard_sync_orphans").insert({
        log_id: l.id,
        mdate: l.mdate,
        mjunp: l.mjunp,
        work_type: l.work_type,
        dashboard_erp_id: l.dashboard_erp_id,
        company_name: l.company_name,
        product_name: l.product_name,
        source: "sync",
        ...boardFields
       });
       if (error) orphan.errors.push({ log_id: l.id, stage: "insert", error: error.message });
      } else if (e.resolved_at) {
       orphan.newlyMissing++;
       const { error } = await supabase.from("dashboard_sync_orphans").update({
        resolved_at: null,
        resolution: null,
        first_missing_at: nowIso,
        last_missing_at: nowIso,
        miss_count: 1,
        ...boardFields
       }).eq("id", e.id);
       if (error) orphan.errors.push({ log_id: l.id, stage: "reopen", error: error.message });
      } else {
       const { error } = await supabase.from("dashboard_sync_orphans").update({
        last_missing_at: nowIso,
        miss_count: Number(e.miss_count) + 1,
        ...boardFields
       }).eq("id", e.id);
       if (error) orphan.errors.push({ log_id: l.id, stage: "update", error: error.message });
      }
     }
     if (orphan.newlyMissing > ORPHAN_MASS_WARN) orphan.massWarning = true;
    }
   }
   orphan.ok = true;
  } catch (e) {
   const msg = String(e?.message || e);
   orphan.ok = msg === "__dry__";
   if (msg !== "__dry__") orphan.error = msg;
  }
  timings.orphanMs = Math.round(performance.now() - orphanT0);
  result.orphan = orphan;
  timings.totalMs = Math.round(performance.now() - t0);
  result.timings = timings;
  result.ok = true;
  await supabase.from("dashboard_sync_runs").insert({
   date,
   mode: result.mode,
   header_count: result.headerCount ?? null,
   new_count: result.newCount ?? result.seededCount ?? null,
   skipped_count: result.skippedAlreadySynced ?? null,
   committed_count: commit ? result.commitResults?.filter((r) => r.status >= 200 && r.status < 300).length ?? 0 : null,
   rollover_checked: rollover.checked ?? null,
   rollover_updated: rollover.updated ?? null,
   rollover_already_done_on_board: rollover.alreadyDoneOnBoard ?? null,
   reconcile_reverted: 0,
   ok: true,
   timings,
   details: {
    version: "v17",
    session: result.session,
    listComplete,
    lateHeaders: result.lateHeaders ?? [],
    adopt: { checked: adopt.checked, adopted: adopt.adopted, parkedExtra: adopt.parkedExtra, warnings: adopt.warnings.length, errors: adopt.errors.length },
    heal: { groups: heal.groups, parked: heal.parked, warnings: heal.warnings, errors: heal.errors.length },
    claimRecovery: { attached: claimRecovery.attached ?? 0, released: claimRecovery.released ?? 0 },
    rolloverSuperseded: rollover.supersededToday ?? 0,
    orphan: { watched: orphan.watched, missing: orphan.missing, newlyMissing: orphan.newlyMissing, reappeared: orphan.reappeared, massWarning: orphan.massWarning, errors: orphan.errors.length, skipped: orphan.skipped ?? null },
    contentSync: { checked: contentSync.checked, changed: contentSync.changed, updated: contentSync.updated, rolledTick: contentSync.rolledTick ?? null, errors: contentSync.errors.length }
   }
  });
  return new Response(JSON.stringify(result, null, 1), { headers: { "Content-Type": "application/json" } });
 } catch (err) {
  timings.totalMs = Math.round(performance.now() - t0);
  result.timings = timings;
  result.ok = false;
  result.error = String(err?.message || err);
  try {
   await supabase.from("dashboard_sync_runs").insert({
    date,
    mode: result.mode,
    header_count: result.headerCount ?? null,
    ok: false,
    error: result.error,
    timings
   });
  } catch (_logErr) {
  }
  return new Response(JSON.stringify(result, null, 1), { status: 500, headers: { "Content-Type": "application/json" } });
 }
});
