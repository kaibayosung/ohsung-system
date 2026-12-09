// slitter2-pad: 슬리터2 현장 태블릿(한줌 PAD 대체)용 Edge Function.

import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

const DB_HOST = "FACTORY-HOST.invalid";
const DB_PORT = 0;
const DB_USER = "ohsung";
const DB_NAME = "ohsung";
const DB_PASS = Deno.env.get("LEVELER_DB_PASS") || ""; // REDACTED: Supabase 비밀값으로 설정

const COLLECT_HOST = "ohsung2.iptime.org";
const COLLECT_PORT = 8000;
const COLLECT_BASE = "http://" + COLLECT_HOST + ":" + COLLECT_PORT;
const RESET_PATH = "/reset_length";
const LINE = "SLITING2";
const IDLE_COIL = "0000000000";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function j(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

async function connect(): Promise<Client> {
  return await new Client().connect({
    hostname: DB_HOST, port: DB_PORT, username: DB_USER,
    password: DB_PASS, db: DB_NAME, timeout: 10000,
  });
}

async function callReset(timeoutMs = 8000): Promise<{ ok: boolean; status: number; body: string }> {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(COLLECT_BASE + RESET_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: ctl.signal,
    });
    const txt = await r.text();
    return { ok: r.status === 200, status: r.status, body: txt.slice(0, 500) };
  } finally {
    clearTimeout(tm);
  }
}

async function tcpReach(hostname: string, port: number, timeoutMs = 7000):
    Promise<{ reachable: boolean; ms?: number; error?: string }> {
  const t0 = Date.now();
  let conn: Deno.TcpConn | null = null;
  const timer = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout " + timeoutMs + "ms")), timeoutMs));
  try {
    conn = await Promise.race([Deno.connect({ hostname, port }), timer]) as Deno.TcpConn;
    return { reachable: true, ms: Date.now() - t0 };
  } catch (e) {
    return { reachable: false, ms: Date.now() - t0, error: String((e as Error)?.message || e) };
  } finally {
    if (conn) { try { conn.close(); } catch (_e) { /* ignore */ } }
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") || "list";

  if (mode === "reset") {
    if (req.method !== "POST") return j({ ok: false, error: "reset 은 POST 입니다." }, 405);
    try {
      const res = await callReset();
      return j({ ok: res.ok, mode: "reset", status: res.status, body: res.body }, res.ok ? 200 : 502);
    } catch (e) {
      return j({ ok: false, mode: "reset", error: String((e as Error)?.message || e) }, 502);
    }
  }

  if (mode === "probe") {
    const collect = await tcpReach(COLLECT_HOST, COLLECT_PORT);
    const db = await tcpReach(DB_HOST, DB_PORT);
    return j({ ok: collect.reachable, mode: "probe", collect, db });
  }

  let cl: Client | null = null;
  try {
    cl = await connect();

    if (mode === "list") {
      const rows = await cl.query(
        `SELECT id, product_name, company_name, specification, original_weight,
                process_rule, box_count, completed_boxes, status,
                DATE_FORMAT(started_at,'%H:%i') AS started,
                DATE_FORMAT(update_time,'%H:%i') AS updated
         FROM erp_data
         WHERE work_type = ? AND work_date = CURDATE()
         ORDER BY FIELD(status,'진행중','준비','완료'), id`,
        [LINE],
      );
      return j({ ok: true, mode: "list", line: LINE, rows });
    }

    if (mode === "selftest") {
      async function startPrev(id: number, coil: string) {
        const rows = await cl!.query(
          `SELECT id, product_name, status, work_type FROM erp_data WHERE id = ? LIMIT 1`, [id]);
        const row = rows[0] || null;
        if (!row) return { id, error: "not found" };
        if (String(row.work_type) !== LINE) return { id, error: "not SLITING2" };
        if (coil && String(row.product_name) !== String(coil))
          return { id, error: "coil mismatch", expected: coil, actual: row.product_name };
        const running = await cl!.query(
          `SELECT id, product_name FROM erp_data WHERE work_type = ? AND status='진행중' AND work_date=CURDATE() AND id <> ?`, [LINE, id]);
        return { id, coil_id: row.product_name, status: row.status,
          will_complete: running.map((r: any) => ({ id: r.id, coil_id: r.product_name })) };
      }
      const start_dry = await startPrev(3981, "G26J150004B");
      const mismatch = await startPrev(3981, "WRONGCOIL");
      const c = await cl.query(`SELECT id, product_name, status FROM erp_data WHERE id=? LIMIT 1`, [3984]);
      return j({ ok: true, mode: "selftest", start_dry, mismatch, complete_target: c[0] || null });
    }

    if (mode === "current") {
      const ing = await cl.query(
        `SELECT COIL_ID AS coil_id, DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') AS ts
         FROM ING_DATA WHERE WORK_TYPE = ? LIMIT 1`,
        [LINE],
      );
      const plc = await cl.query(
        `SELECT COIL_ID AS coil_id, LENGTH AS length, RUN AS run,
                LINE_SPEED_VALUE AS line_speed,
                DATE_FORMAT(TIMESTAMP,'%Y-%m-%d %H:%i:%s') AS ts
         FROM plc_data ORDER BY ID DESC LIMIT 1`,
      );
      return j({ ok: true, mode: "current", ing: ing[0] || null, plc: plc[0] || null });
    }

    let body: any = {};
    if (req.method === "POST") {
      try { body = await req.json(); } catch (_e) { body = {}; }
    }
    const commit = body.commit === true || url.searchParams.get("commit") === "true";

    if (mode === "start") {
      const id = Number(body.id);
      if (!id || !Number.isFinite(id)) return j({ ok: false, error: "id(작업지시서 번호)가 필요합니다." }, 400);

      const rows = await cl.query(
        `SELECT id, product_name, company_name, specification, status, work_type, started_at
         FROM erp_data WHERE id = ? LIMIT 1`, [id],
      );
      const row = rows[0] || null;
      if (!row) return j({ ok: false, id, error: "작업지시서를 찾을 수 없습니다." }, 404);
      if (String(row.work_type) !== LINE)
        return j({ ok: false, id, error: `슬리터2 작업이 아닙니다 (work_type=${row.work_type}).` }, 400);
      if (body.coil_id && String(row.product_name) !== String(body.coil_id))
        return j({ ok: false, id, error: "코일 ID가 일치하지 않습니다. 목록을 새로고침해주세요.",
          expected: body.coil_id, actual: row.product_name }, 409);

      // 자동완료 대상은 "오늘" 진행중만 — 과거의 미마감 유령 레코드(다른 날짜)는 건드리지 않음
      const running = await cl.query(
        `SELECT id, product_name FROM erp_data
         WHERE work_type = ? AND status = '진행중' AND work_date = CURDATE() AND id <> ?`, [LINE, id],
      );

      const preview = {
        id, coil_id: row.product_name, company_name: row.company_name,
        specification: row.specification,
        will_complete: running.map((r: any) => ({ id: r.id, coil_id: r.product_name })),
        will_reset: body.reset === true,
      };

      if (!commit) return j({ ok: true, mode: "start", dryRun: true, ...preview });

      await cl.execute(
        `UPDATE erp_data SET status='완료', update_time=NOW()
         WHERE work_type = ? AND status='진행중' AND work_date = CURDATE() AND id <> ?`, [LINE, id],
      );
      await cl.execute(
        `UPDATE erp_data
         SET status='진행중', started_at=COALESCE(started_at, NOW()), update_time=NOW()
         WHERE id = ?`, [id],
      );
      const upd = await cl.execute(
        `UPDATE ING_DATA SET COIL_ID = ?, TIMESTAMP = NOW() WHERE WORK_TYPE = ?`,
        [row.product_name, LINE],
      );
      if ((upd.affectedRows ?? 0) === 0) {
        await cl.execute(
          `INSERT INTO ING_DATA (WORK_TYPE, COIL_ID, TIMESTAMP) VALUES (?, ?, NOW())`,
          [LINE, row.product_name],
        );
      }
      let reset: any = null;
      if (body.reset === true) {
        try { reset = await callReset(); } catch (e) { reset = { ok: false, error: String((e as Error)?.message || e) }; }
      }
      return j({ ok: true, mode: "start", committed: true, ...preview, reset });
    }

    if (mode === "complete") {
      const id = Number(body.id);
      if (!id || !Number.isFinite(id)) return j({ ok: false, error: "id(작업지시서 번호)가 필요합니다." }, 400);

      const rows = await cl.query(
        `SELECT id, product_name, company_name, status, work_type FROM erp_data WHERE id = ? LIMIT 1`, [id],
      );
      const row = rows[0] || null;
      if (!row) return j({ ok: false, id, error: "작업지시서를 찾을 수 없습니다." }, 404);
      if (String(row.work_type) !== LINE)
        return j({ ok: false, id, error: `슬리터2 작업이 아닙니다 (work_type=${row.work_type}).` }, 400);

      const preview = { id, coil_id: row.product_name, company_name: row.company_name, current_status: row.status };
      if (!commit) return j({ ok: true, mode: "complete", dryRun: true, ...preview });

      await cl.execute(
        `UPDATE erp_data SET status='완료', update_time=NOW() WHERE id = ? AND work_type = ?`, [id, LINE],
      );
      const upd = await cl.execute(
        `UPDATE ING_DATA SET COIL_ID = ?, TIMESTAMP = NOW() WHERE WORK_TYPE = ?`, [IDLE_COIL, LINE],
      );
      if ((upd.affectedRows ?? 0) === 0) {
        await cl.execute(
          `INSERT INTO ING_DATA (WORK_TYPE, COIL_ID, TIMESTAMP) VALUES (?, ?, NOW())`, [LINE, IDLE_COIL],
        );
      }
      return j({ ok: true, mode: "complete", committed: true, ...preview });
    }

    return j({ ok: false, error: "알 수 없는 mode: " + mode }, 400);
  } catch (err) {
    return j({ ok: false, mode, error: String((err as Error)?.message || err) }, 500);
  } finally {
    if (cl) { try { await cl.close(); } catch (_e) { /* ignore */ } }
  }
});
