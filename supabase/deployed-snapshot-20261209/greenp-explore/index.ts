// greenp-explore: 그린ERP 쓰기(입력) 자동화 가능성을 확인하기 위한 일회성 탐색용 함수.
// 실제 데이터를 쓰는 액션(insert/update/write 계열)은 절대 호출하지 않고,
// 화면(HTML/JS) 구조만 읽어와서 등록 폼이 어떤 엑드포인트·파라미터를 쓰는지 파악하는 용도입니다.
//
// 호출: GET/POST ?path=/greenp/ibgo/ibgoJunpWritePop.php&offset=0&limit=8000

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

async function greenpLogin(): Promise<string> {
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

  return [keyCookie, loginCookie].filter(Boolean).join("; ");
}

const BLOCKED_SUBMIT_TYPES = new Set([
  "insert", "update", "delete", "write", "save", "regist", "register", "add", "modify", "remove", "del",
]);

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const path = url.searchParams.get("path") || "";
  const doPost = url.searchParams.get("post") === "1";
  const submitType = url.searchParams.get("submitType") || "";
  const offset = parseInt(url.searchParams.get("offset") || "0", 10) || 0;
  const limit = parseInt(url.searchParams.get("limit") || "6000", 10) || 6000;

  if (!path || !path.startsWith("/")) {
    return new Response(JSON.stringify({ ok: false, error: "path 파라미터가 필요합니다" }), { status: 400 });
  }
  if (submitType && BLOCKED_SUBMIT_TYPES.has(submitType.toLowerCase())) {
    return new Response(JSON.stringify({ ok: false, error: `안전상 차단된 submitType입니다: ${submitType}` }), { status: 400 });
  }

  try {
    const cookie = await greenpLogin();

    let res: Response;
    if (doPost) {
      const body = new URLSearchParams();
      if (submitType) body.set("submitType", submitType);
      for (const [k, v] of url.searchParams.entries()) {
        if (k.startsWith("extra_")) body.set(k.slice(6), v);
      }
      res = await fetch(`${GREENP_BASE}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
        body: body.toString(),
      });
    } else {
      res = await fetch(`${GREENP_BASE}${path}`, {
        method: "GET",
        headers: { Cookie: cookie },
      });
    }

    const text = await res.text();
    return new Response(JSON.stringify({
      ok: true,
      path,
      status: res.status,
      contentType: res.headers.get("content-type"),
      bodyLength: text.length,
      offset,
      limit,
      bodyPreview: text.slice(offset, offset + limit),
    }, null, 1), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String((err as Error)?.message || err) }), { status: 500 });
  }
});
