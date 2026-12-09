// erp-detail-probe: 읽기 전용 조사용 Edge Function.
// osungProdJoborderUpdateAction.php(작업지시서 상세)가 실제로 어떤 형식(JSON/바이너리 엑셀 등)의
// 응답을 주는지, 어떤 파라미터가 필요한지 확인하기 위한 진단 도구입니다.
// 그 어떤 테이블에도 쓰지 않고, 그 어떤 외부 시스템에도 쓰지 않습니다(순수 조회).

import forge from "npm:node-forge@1.3.1";

const GREENP_BASE = "http://greenpweb.co.kr";

function parseSetCookie(headers: Headers): string {
  const raw = headers.get("set-cookie");
  if (!raw) return "";
  return raw.split(/,(?=[^ ]+=)/).map((c) => c.split(";")[0]).join("; ");
}

function makeRandomKey(len: number): string {
  const map = "abcdefghijklmnopqrstuvwxyz0123456789~!@#%^&*()_+';,./";
  let key = "";
  for (let i = 0; i < len; i++) key += map.charAt(Math.floor(Math.random() * map.length));
  return key;
}

async function aesEncryptHex(plaintext: string, keyStr: string): Promise<string> {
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

async function greenpLogin(): Promise<{ cookie: string; ms: number }> {
  const t0 = performance.now();
  const user = Deno.env.get("GREENP_USER") || "";
  const pass = Deno.env.get("GREENP_PASS") || "";
  if (!user || !pass) throw new Error("GREENP_USER / GREENP_PASS 시크릿이 설정되어 있지 않습니다.");

  const keyRes = await fetch(`${GREENP_BASE}/greenp/pmem/login_do.php`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ submitType: "create_key" }).toString(),
  });
  const keyCookie = parseSetCookie(keyRes.headers);
  const keyJson = await keyRes.json();
  if (keyJson.result_cd !== "OK") throw new Error("RSA 키 발급 실패: " + keyJson.message);
  const publicKeyPem = keyJson.public_key as string;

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
      ...(keyCookie ? { Cookie: keyCookie } : {}),
    },
    body: new URLSearchParams({
      submitType: "login",
      req_data: reqDataHex,
      crypt_key_enc: cryptKeyEncB64,
      saveid_yn: "N",
    }).toString(),
  });
  const loginCookie = parseSetCookie(loginRes.headers);
  const loginJson = await loginRes.json();
  if (loginJson.result_cd !== "OK") throw new Error("로그인 실패: " + loginJson.message);

  const cookie = [keyCookie, loginCookie].filter(Boolean).join("; ");
  return { cookie, ms: Math.round(performance.now() - t0) };
}

async function fetchActionMeta(cookie: string, path: string, params: Record<string, string>) {
  const t0 = performance.now();
  const res = await fetch(`${GREENP_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookie,
    },
    body: new URLSearchParams(params).toString(),
  });
  const ms = Math.round(performance.now() - t0);
  const contentType = res.headers.get("content-type") || "";
  const buf = new Uint8Array(await res.arrayBuffer());
  let sampleText: string | null = null;
  let looksJson = false;
  try {
    const text = new TextDecoder().decode(buf);
    sampleText = text.slice(0, 1500);
    JSON.parse(text);
    looksJson = true;
  } catch (_e) {
    // not JSON, leave as-is
  }
  return {
    status: res.status,
    contentType,
    byteLength: buf.length,
    ms,
    looksJson,
    sampleText,
    sampleBase64: looksJson ? null : forgeBase64(buf.slice(0, 300)),
  };
}

function forgeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const date = url.searchParams.get("date") || new Date().toISOString().slice(0, 10);
  const limit = parseInt(url.searchParams.get("limit") || "1", 10);

  const result: Record<string, any> = { date, limit };
  try {
    const { cookie, ms: loginMs } = await greenpLogin();
    result.loginMs = loginMs;

    const listT0 = performance.now();
    const listRes = await fetch(`${GREENP_BASE}/greenp/prod/osung/osungProdJoborderListAction.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
      body: new URLSearchParams({
        submitType: "select",
        sort_field: "",
        sort_asc: "",
        mid: "1001",
        uid: "5",
        sh_value: "",
        sh_value2: "",
        sh_date_fr: date,
        sh_date_to: date,
        gubunChk1: "y",
        gubunChk2: "y",
        gubunChk3: "y",
      }).toString(),
    });
    const listJson = await listRes.json();
    result.listMs = Math.round(performance.now() - listT0);
    result.listTotalRecord = listJson.totalRecord;
    const rows = (listJson.data || []) as any[];
    result.listSampleRow = rows[0] || null;
    result.listRowCount = rows.length;

    // 상세 엔드포인트 후보 파라미터로 시도 — 응답 형식/필요 파라미터를 진단.
    result.detailProbes = [];
    for (const row of rows.slice(0, Math.max(1, limit))) {
      const candidateParams: Record<string, string> = {
        submitType: "excel",
        mid: "1001",
        uid: "5",
        mjunp: String(row.mjunp ?? ""),
        mdate: String(row.mdate ?? ""),
      };
      try {
        const probe = await fetchActionMeta(cookie, "/greenp/prod/osung/osungProdJoborderUpdateAction.php", candidateParams);
        result.detailProbes.push({ mjunp: row.mjunp, mdate: row.mdate, params: candidateParams, ...probe });
      } catch (e) {
        result.detailProbes.push({ mjunp: row.mjunp, mdate: row.mdate, params: candidateParams, error: String((e as Error)?.message || e) });
      }
    }

    result.ok = true;
    return new Response(JSON.stringify(result, null, 1), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    result.ok = false;
    result.error = String((err as Error)?.message || err);
    return new Response(JSON.stringify(result, null, 1), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
