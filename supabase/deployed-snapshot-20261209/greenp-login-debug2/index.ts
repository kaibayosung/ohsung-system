// Debug: full RSA+AES login replication test (does NOT write to DB)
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
  for (let i = 0; i < len; i++) {
    key += map.charAt(Math.floor(Math.random() * map.length));
  }
  return key;
}

// Replicate GibberishAES.aesEncrypt: AES-256-CBC, zero IV, key = raw UTF-8 bytes of key string,
// PKCS7 padding, output as lowercase hex (NOT base64, NOT salted).
async function aesEncryptHex(plaintext: string, keyStr: string): Promise<string> {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyStr); // should be 32 bytes for 256-bit AES
  const iv = new Uint8Array(16); // all zero
  const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-CBC", iv }, cryptoKey, enc.encode(plaintext));
  const bytes = new Uint8Array(ciphertext);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

Deno.serve(async (_req) => {
  try {
    const user = Deno.env.get("GREENP_USER") || "";
    const pass = Deno.env.get("GREENP_PASS") || "";

    // Step 1: create_key
    const keyRes = await fetch(`${GREENP_BASE}/greenp/pmem/login_do.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ submitType: "create_key" }).toString(),
    });
    const keyCookie = parseSetCookie(keyRes.headers);
    const keyJson = await keyRes.json();
    const publicKeyPem = keyJson.public_key as string;

    // Step 2: build paramString + encrypt
    const paramString = `----------------<userid>${user}</userid><userpw>${pass}</userpw>`;
    const cryptKey = makeRandomKey(32);
    const reqDataHex = await aesEncryptHex(paramString, cryptKey);

    // RSA PKCS1v1.5 encrypt cryptKey with server's public key, using node-forge
    const publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
    const encryptedBytes = publicKey.encrypt(cryptKey, "RSAES-PKCS1-V1_5");
    const cryptKeyEncB64 = forge.util.encode64(encryptedBytes);

    // Step 3: login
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
    const loginJson = await loginRes.json().catch(async () => ({ parseError: true, raw: await loginRes.text() }));

    const sessionCookie = [keyCookie, loginCookie].filter(Boolean).join("; ");

    // Step 4: try a data page with the session cookie
    let dataCheck = null;
    if (loginJson && (loginJson as any).result_cd === "OK") {
      const dataRes = await fetch(`${GREENP_BASE}/greenp/prod/osung/osungProdJoborderListPop.php`, {
        headers: { Cookie: sessionCookie },
      });
      const dataHtml = await dataRes.text();
      dataCheck = {
        status: dataRes.status,
        length: dataHtml.length,
        looksLikeLogin: /login\.php/i.test(dataHtml) && dataHtml.length < 5000,
        snippet: dataHtml.slice(0, 300),
      };
    }

    return new Response(
      JSON.stringify(
        {
          ok: true,
          hasCredentials: !!(user && pass),
          keyCookiePresent: !!keyCookie,
          publicKeyPresent: !!publicKeyPem,
          loginStatus: loginRes.status,
          loginCookiePresent: !!loginCookie,
          loginJson,
          dataCheck,
        },
        null,
        1
      ),
      { headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String((err as Error)?.message || err), stack: (err as Error)?.stack }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
