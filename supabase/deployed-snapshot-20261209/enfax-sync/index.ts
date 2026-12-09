// enfax-sync: 엔팩스(enfax.com) 받은팩스함 실데이터를 서버측(Edge Function)
// 자동 로그인 후 가져와 Supabase enfax_inbox 테이블에 반영합니다.
//
// [v7] 범위: enFax측 로그인 보안이 강화되어 자동(주기적) 호출을 모두 제거하고,
// 영업화면(발주 접수)의 "FAX 정보 확인하기" 버튼을 통해서만 수동으로 호출되도록 변경.
// 브라우저(다른 도메인)에서 직접 호출하므로 CORS 헤더와 OPTIONS 프리플라이트 처리를 추가함.
//
// [중요] 세션 캐싱: 매번 새로 로그인하면 엔팩스가 "새로운 환경에서 로그인" 알림 메일을 매번 보내므로,
// enfax_session 테이블에 세션(쿠키+CSRF)을 저장해두고 재사용합니다. 세션이 유효한동안은 재로그인하지 않습니다.
//
// 흥름:
//   1) enfax_session에 저장된 기존 세션이 있고 유효하면 그대로 재사용 (로그인 생략)
//   2) 없거나 만료/무효하면 실제 브라우저 흥름으로 재로그인 후 새 세션 저장
//   3) GET /fax/receive-box?faxReceiveSaveType=RECEIVE&recordCount=N&pageNo=1&pageSize=N 로 목록 조회
//
// ENFAX_USER / ENFAX_PASS 는 Supabase Edge Function Secrets 로만 저장되어 있으며 이 코드에는 평문 자격증명이 없습니다.
//
// 호출: GET/POST ?recordCount=100

import { createClient } from "jsr:@supabase/supabase-js@2";

const ENFAX_BASE = "https://www.enfax.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const SESSION_MAX_AGE_MS = 6 * 3600 * 1000; // 6시간까지는 재로그인 없이 재사용 시도

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function extractSetCookies(headers: Headers): string[] {
  // deno-lint-ignore no-explicit-any
  const anyHeaders = headers as any;
  if (typeof anyHeaders.getSetCookie === "function") {
    const arr = anyHeaders.getSetCookie();
    if (Array.isArray(arr) && arr.length > 0) return arr;
  }
  const raw = headers.get("set-cookie");
  if (!raw) return [];
  return raw.split(/,(?=[^ ]+=)/);
}

function mergeCookies(jar: Map<string, string>, setCookies: string[]) {
  for (const sc of setCookies) {
    const pair = sc.split(";")[0];
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (name) jar.set(name, value);
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function loadCachedSession(supabase: any): Promise<{ jar: Map<string, string>; csrfToken: string } | null> {
  const { data } = await supabase.from("enfax_session").select("*").eq("id", 1).maybeSingle();
  if (!data) return null;
  const ageMs = Date.now() - new Date(data.updated_at).getTime();
  if (ageMs > SESSION_MAX_AGE_MS) return null;
  const jar = new Map<string, string>(Object.entries(data.cookie_jar || {}));
  if (jar.size === 0) return null;
  return { jar, csrfToken: data.csrf_token };
}

async function saveSession(supabase: any, jar: Map<string, string>, csrfToken: string) {
  const obj = Object.fromEntries(jar.entries());
  await supabase.from("enfax_session").upsert({ id: 1, cookie_jar: obj, csrf_token: csrfToken, updated_at: new Date().toISOString() });
}

async function verifySession(jar: Map<string, string>, csrfToken: string): Promise<boolean> {
  try {
    const url = `${ENFAX_BASE}/fax/receive-box?faxReceiveSaveType=RECEIVE&recordCount=1&pageNo=1&pageSize=1`;
    const res = await fetch(url, {
      headers: {
        "Cookie": cookieHeader(jar),
        "X-Csrf-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
        "Accept": "application/json",
        "User-Agent": UA,
      },
    });
    if (!res.ok) return false;
    const json = await res.json();
    return String(json.resCd) === "200";
  } catch (_e) {
    return false;
  }
}

async function freshLogin(): Promise<{ jar: Map<string, string>; csrfToken: string }> {
  const user = Deno.env.get("ENFAX_USER") || "";
  const pass = Deno.env.get("ENFAX_PASS") || "";
  if (!user || !pass) {
    throw new Error("ENFAX_USER / ENFAX_PASS 시크릿이 설정되어 있지 않습니다.");
  }

  const jar = new Map<string, string>();

  const initRes = await fetch(`${ENFAX_BASE}/fax/view/receive`, { headers: { "User-Agent": UA } });
  mergeCookies(jar, extractSetCookies(initRes.headers));
  const initHtml = await initRes.text();
  const initCsrfMatch = initHtml.match(/name="_csrf"\s+value="([^"]+)"/) || initHtml.match(/name="_csrf" content="([^"]+)"/);
  if (!initCsrfMatch) throw new Error("초기 CSRF 토큰을 찾을 수 없습니다.");
  const loginCsrf = initCsrfMatch[1];

  const loginRes = await fetch(`${ENFAX_BASE}/common/loginAct`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Cookie": cookieHeader(jar),
      "User-Agent": UA,
    },
    body: new URLSearchParams({ userId: user, userPwd: pass, _csrf: loginCsrf }).toString(),
  });
  mergeCookies(jar, extractSetCookies(loginRes.headers));

  const afterRes = await fetch(`${ENFAX_BASE}/fax/view/receive`, { headers: { "Cookie": cookieHeader(jar), "User-Agent": UA } });
  mergeCookies(jar, extractSetCookies(afterRes.headers));
  const afterHtml = await afterRes.text();

  if (afterHtml.includes('name="userPwd"') || afterHtml.includes('id="loginForm"')) {
    throw new Error("로그인 실패: 아이디 또는 비밀번호가 올바르지 않습니다.");
  }

  const csrf2 = afterHtml.match(/name="_csrf" content="([^"]+)"/);
  const csrfToken = csrf2 ? csrf2[1] : loginCsrf;

  return { jar, csrfToken };
}

async function enfaxLogin(supabase: any): Promise<{ jar: Map<string, string>; csrfToken: string; reused: boolean }> {
  const cached = await loadCachedSession(supabase);
  if (cached && (await verifySession(cached.jar, cached.csrfToken))) {
    return { ...cached, reused: true };
  }
  const fresh = await freshLogin();
  await saveSession(supabase, fresh.jar, fresh.csrfToken);
  return { ...fresh, reused: false };
}

async function fetchFaxList(jar: Map<string, string>, csrfToken: string, recordCount: number): Promise<any[]> {
  const url = `${ENFAX_BASE}/fax/receive-box?faxReceiveSaveType=RECEIVE&recordCount=${recordCount}&pageNo=1&pageSize=${recordCount}`;
  const res = await fetch(url, {
    headers: {
      "Cookie": cookieHeader(jar),
      "X-Csrf-Token": csrfToken,
      "X-Requested-With": "XMLHttpRequest",
      "Accept": "application/json, text/javascript, */*; q=0.01",
      "User-Agent": UA,
    },
  });
  if (!res.ok) throw new Error(`팩스함 조회 HTTP 오류: ${res.status}`);
  const json = await res.json();
  if (String(json.resCd) !== "200") throw new Error("팩스함 조회 실패: " + json.resMsg);
  return json.resObj?.list || [];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  const recordCount = Math.min(Number(url.searchParams.get("recordCount") || "100"), 300);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const result: Record<string, any> = { recordCount };

  try {
    const { jar, csrfToken, reused } = await enfaxLogin(supabase);
    result.loginOk = true;
    result.sessionReused = reused;

    const list = await fetchFaxList(jar, csrfToken, recordCount);
    result.fetched = list.length;

    const rows = list
      .filter((r: any) => r && r.receiveNo)
      .map((r: any) => {
        const receivedAtIso = r.receiveDt ? `${r.receiveDt}+09:00` : new Date().toISOString();
        return {
          receive_no: r.receiveNo,
          sender: r.subject || null,
          fax_number: r.sendFaxNumber || null,
          received_at: receivedAtIso,
          pages: r.pages ?? 1,
          file_name: r.fileName || null,
          file_path: r.filePath || null,
        };
      });

    let insertedCount = 0;
    if (rows.length > 0) {
      const { data, error } = await supabase
        .from("enfax_inbox")
        .upsert(rows, { onConflict: "receive_no", ignoreDuplicates: true })
        .select("id");
      if (error) throw new Error("enfax_inbox upsert 실패: " + error.message);
      insertedCount = data?.length || 0;
    }
    result.insertedCount = insertedCount;

    await supabase.from("greenp_sync_logs").insert({
      target_table: "enfax_inbox",
      record_count: insertedCount,
      status: "성공",
    });

    result.ok = true;
    return new Response(JSON.stringify(result, null, 1), { headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
  } catch (err) {
    try {
      await supabase.from("greenp_sync_logs").insert({ target_table: "enfax_inbox", record_count: 0, status: "실패" });
    } catch (_e) {
      // ignore logging failure
    }
    result.ok = false;
    result.error = String((err as Error)?.message || err);
    return new Response(JSON.stringify(result, null, 1), { status: 500, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
  }
});
