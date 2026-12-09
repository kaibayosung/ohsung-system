// enfax-send-discover v6: 로그인 세션으로 실제 팩스 발송 화면/엔드포인트를 재탐색합니다.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ENFAX_BASE = "https://www.enfax.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const SESSION_MAX_AGE_MS = 6 * 3600 * 1000;

function extractSetCookies(headers: Headers): string[] {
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
async function loadCachedSession(supabase: any) {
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
    const res = await fetch(url, { headers: { "Cookie": cookieHeader(jar), "X-Csrf-Token": csrfToken, "X-Requested-With": "XMLHttpRequest", "Accept": "application/json", "User-Agent": UA } });
    if (!res.ok) return false;
    const json = await res.json();
    return String(json.resCd) === "200";
  } catch (_e) { return false; }
}
async function freshLogin() {
  const user = Deno.env.get("ENFAX_USER") || "";
  const pass = Deno.env.get("ENFAX_PASS") || "";
  if (!user || !pass) throw new Error("ENFAX_USER / ENFAX_PASS 시크릿이 설정되어 있지 않습니다.");
  const jar = new Map<string, string>();
  const initRes = await fetch(`${ENFAX_BASE}/fax/view/receive`, { headers: { "User-Agent": UA } });
  mergeCookies(jar, extractSetCookies(initRes.headers));
  const initHtml = await initRes.text();
  const initCsrfMatch = initHtml.match(/name="_csrf"\s+value="([^"]+)"/) || initHtml.match(/name="_csrf" content="([^"]+)"/);
  if (!initCsrfMatch) throw new Error("초기 CSRF 토큰을 찾을 수 없습니다.");
  const loginCsrf = initCsrfMatch[1];
  const loginRes = await fetch(`${ENFAX_BASE}/common/loginAct`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", "Cookie": cookieHeader(jar), "User-Agent": UA }, body: new URLSearchParams({ userId: user, userPwd: pass, _csrf: loginCsrf }).toString() });
  mergeCookies(jar, extractSetCookies(loginRes.headers));
  const afterRes = await fetch(`${ENFAX_BASE}/fax/view/receive`, { headers: { "Cookie": cookieHeader(jar), "User-Agent": UA } });
  mergeCookies(jar, extractSetCookies(afterRes.headers));
  const afterHtml = await afterRes.text();
  if (afterHtml.includes('name="userPwd"') || afterHtml.includes('id="loginForm"')) throw new Error("로그인 실패");
  const csrf2 = afterHtml.match(/name="_csrf" content="([^"]+)"/);
  const csrfToken = csrf2 ? csrf2[1] : loginCsrf;
  return { jar, csrfToken };
}
async function enfaxLogin(supabase: any) {
  const cached = await loadCachedSession(supabase);
  if (cached && (await verifySession(cached.jar, cached.csrfToken))) return { ...cached, reused: true };
  const fresh = await freshLogin();
  await saveSession(supabase, fresh.jar, fresh.csrfToken);
  return { ...fresh, reused: false };
}

Deno.serve(async (req) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);
  const out: Record<string, any> = {};
  try {
    const { jar, csrfToken, reused } = await enfaxLogin(supabase);
    out.loginOk = true; out.sessionReused = reused;

    // 1) 메인 포털(로그인 후) 에서 네비게이션 링크 전체 수집 - 실제 '보내기' 메뉴 URL을 찾기 위함
    const mainRes = await fetch(`${ENFAX_BASE}/`, { headers: { "Cookie": cookieHeader(jar), "User-Agent": UA } });
    const mainHtml = await mainRes.text();
    const hrefs = [...mainHtml.matchAll(/href="([^"]*(?:fax|send)[^"]*)"/gi)].map((m) => m[1]);
    out.mainPageStatus = mainRes.status;
    out.navLinksWithFaxOrSend = [...new Set(hrefs)].slice(0, 40);

    // 2) /fax/view/send 페이지 (인증 세션 포함) 조사
    const sendRes = await fetch(`${ENFAX_BASE}/fax/view/send`, { headers: { "Cookie": cookieHeader(jar), "User-Agent": UA } });
    const sendHtml = await sendRes.text();
    out.sendPageStatus = sendRes.status;
    out.sendPageLength = sendHtml.length;
    out.sendPageHasForm = /<form/i.test(sendHtml);
    out.sendPageHasLoginForm = sendHtml.includes('id="loginForm"') || sendHtml.includes('name="userPwd"');
    const iframeSrcs = [...sendHtml.matchAll(/<iframe[^>]*src="([^"]+)"/gi)].map((m) => m[1]);
    out.sendPageIframes = iframeSrcs;
    const scriptSrcs = [...sendHtml.matchAll(/<script[^>]*src="([^"]+)"/gi)].map((m) => m[1]);
    out.sendPageScriptSrcs = scriptSrcs;
    const actMatches = [...sendHtml.matchAll(/[a-zA-Z_$][a-zA-Z0-9_$]*Act\b/g)].map((m) => m[0]);
    out.sendPageActIdentifiers = [...new Set(actMatches)];
    const pathMatches = [...sendHtml.matchAll(/["'](\/(?:fax|common)\/[a-zA-Z0-9_\-\/]+)["']/g)].map((m) => m[1]);
    out.sendPagePaths = [...new Set(pathMatches)];
    out.sendPageSnippet = sendHtml.slice(0, 800);

    // 3) iframe이 있으면 그 안도 조사
    if (iframeSrcs.length > 0) {
      const iframeUrl = iframeSrcs[0].startsWith("http") ? iframeSrcs[0] : `${ENFAX_BASE}${iframeSrcs[0].startsWith("/") ? "" : "/"}${iframeSrcs[0]}`;
      const ifRes = await fetch(iframeUrl, { headers: { "Cookie": cookieHeader(jar), "User-Agent": UA } });
      const ifHtml = await ifRes.text();
      out.iframeStatus = ifRes.status;
      out.iframeHasForm = /<form/i.test(ifHtml);
      out.iframePathMatches = [...new Set([...ifHtml.matchAll(/["'](\/[a-zA-Z0-9_\-\/]+)["']/g)].map((m) => m[1]))].filter((p) => p.includes("fax") || p.includes("send")).slice(0, 30);
      out.iframeSnippet = ifHtml.slice(0, 500);
    }

    out.ok = true;
    return new Response(JSON.stringify(out, null, 1), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    out.ok = false;
    out.error = String((err as Error)?.message || err);
    return new Response(JSON.stringify(out, null, 1), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
