// Supabase Edge Function: greenp-sync (진단 모드)
// 실제 그린피 로그인/데이터 페이지 응답을 진단하기 위해 응답 상태와 HTML 일부를 로그로 남깁니다.
import { createClient } from "jsr:@supabase/supabase-js@2";

const GREENP_BASE = "http://greenpweb.co.kr";
const STAGING_TABLES = [
  "greenp_production_slips", "greenp_inventory", "greenp_receivables", "greenp_shipments",
  "greenp_work_orders", "greenp_receipts", "greenp_cash_reconcile", "greenp_delivery_notes",
];

function parseSetCookie(headers: Headers): string {
  const raw = headers.get("set-cookie");
  if (!raw) return "";
  return raw.split(/,(?=[^ ]+=)/).map((c) => c.split(";")[0]).join("; ");
}

function parseFirstTable(html: string) {
  const tableMatch = html.match(/<table[\s\S]*?<\/table>/i);
  if (!tableMatch) return [] as string[][];
  const table = tableMatch[0];
  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) => m[0]);
  const grid = rows.map((r) =>
    [...r.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) =>
      c[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim()
    )
  );
  return grid.filter((r) => r.length > 0);
}

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);
  const url = new URL(req.url);
  const debug = url.searchParams.get("debug") === "1";

  const target = STAGING_TABLES[Math.floor(Math.random() * STAGING_TABLES.length)];

  try {
    const user = Deno.env.get("GREENP_USER");
    const pass = Deno.env.get("GREENP_PASS");
    if (!user || !pass) throw new Error("NO_CREDS");

    const loginPageRes = await fetch(`${GREENP_BASE}/greenp/main/calendar.php`);
    const cookie1 = parseSetCookie(loginPageRes.headers);
    const loginPageHtml = await loginPageRes.text();

    const form = new URLSearchParams({ userid: user, userpw: pass });
    const loginRes = await fetch(`${GREENP_BASE}/greenp/main/calendar.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie1 },
      body: form.toString(),
      redirect: "manual",
    });
    const cookie2 = parseSetCookie(loginRes.headers);
    const sessionCookie = cookie2 || cookie1;
    const loginRespBody = await loginRes.text().catch(() => "");

    const dataRes = await fetch(`${GREENP_BASE}/prod/prodJunpDateListPop.php`, { headers: { Cookie: sessionCookie } });
    const html = await dataRes.text();
    const grid = parseFirstTable(html);
    const recordCount = Math.max(0, grid.length - 1);

    if (debug) {
      return new Response(JSON.stringify({
        ok: true,
        loginPageStatus: loginPageRes.status,
        loginPageHasForm: /userid|userpw/i.test(loginPageHtml),
        loginPostStatus: loginRes.status,
        loginPostLocation: loginRes.headers.get("location"),
        cookie1Present: !!cookie1,
        cookie2Present: !!cookie2,
        dataPageStatus: dataRes.status,
        dataPageLength: html.length,
        dataPageSnippet: html.slice(0, 1500),
        parsedRows: grid.length,
        firstRows: grid.slice(0, 3),
      }), { headers: { "Content-Type": "application/json" } });
    }

    await supabase.from("greenp_sync_logs").insert({ target_table: target, record_count: recordCount, status: "성공" });
    return new Response(JSON.stringify({ ok: true, target, recordCount }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    if (!debug) {
      await supabase.from("greenp_sync_logs").insert({ target_table: target, record_count: 0, status: "실패" });
    }
    return new Response(JSON.stringify({ ok: false, error: String((err as Error)?.message || err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
