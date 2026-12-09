import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const LEVELER_DB_HOST = "FACTORY-HOST.invalid";
const LEVELER_DB_PORT = 0;
const LEVELER_DB_USER = "ohsung";
const LEVELER_DB_PASS = ""; // REDACTED: Supabase 비밀값으로 설정
const LEVELER_DB_NAME = "ohsung";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (_req) => {
  let client = null;
  try {
    client = await new Client().connect({
      hostname: LEVELER_DB_HOST,
      port: LEVELER_DB_PORT,
      username: LEVELER_DB_USER,
      password: LEVELER_DB_PASS,
      db: LEVELER_DB_NAME,
      timeout: 15000,
    });

    const dbNow = await client.query("SELECT NOW() AS db_now, @@session.time_zone AS tz, CURDATE() AS db_curdate");

    const plcAllCoilsToday = await client.query(
      "SELECT COIL_ID, MAX(TIMESTAMP) AS last_ts, MIN(TIMESTAMP) AS first_ts, COUNT(*) AS cnt FROM plc_data WHERE DATE(TIMESTAMP) = CURDATE() GROUP BY COIL_ID ORDER BY last_ts DESC",
    );

    const plcLast24h = await client.query(
      "SELECT COIL_ID, MAX(TIMESTAMP) AS last_ts, MIN(TIMESTAMP) AS first_ts, COUNT(*) AS cnt FROM plc_data WHERE TIMESTAMP >= NOW() - INTERVAL 24 HOUR GROUP BY COIL_ID ORDER BY last_ts DESC",
    );

    const plcDateRange = await client.query(
      "SELECT MIN(TIMESTAMP) AS earliest, MAX(TIMESTAMP) AS latest FROM plc_data",
    );

    const erpSlitting2Today = await client.query(
      "SELECT product_name, status FROM erp_data WHERE work_type = 'SLITING2' AND work_date = CURDATE() ORDER BY update_time DESC",
    );

    const erpSlittingAllToday = await client.query(
      "SELECT work_type, COUNT(*) cnt FROM erp_data WHERE work_date = CURDATE() GROUP BY work_type",
    );

    return jsonResponse({
      ok: true,
      db_now: dbNow,
      plc_all_coils_today: plcAllCoilsToday,
      plc_last_24h: plcLast24h,
      plc_date_range: plcDateRange,
      erp_slitting2_today_count: erpSlitting2Today.length,
      erp_slitting2_today_sample: erpSlitting2Today.slice(0, 15),
      erp_work_type_counts_today: erpSlittingAllToday,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err?.message || err) }, 500);
  } finally {
    if (client) {
      try { await client.close(); } catch (_e) {}
    }
  }
});
