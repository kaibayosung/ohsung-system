import { Client } from "https://deno.land/x/mysql@v2.12.1/mod.ts";

// 불량 이미지 — 메타데이터 전용 (상용 MariaDB). 이미지 파일은 OCR 개발서버에 저장, 여긴 file_path만 기록.
const CORS: Record<string,string> = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const TYPES = ["scratch", "flatness", "thickness"];

async function db(): Promise<Client> {
  const pass = Deno.env.get("LEVELER_DB_PASS") || ""; if (!pass) throw new Error("LEVELER_DB_PASS secret");
  return await new Client().connect({ hostname: Deno.env.get("LEVELER_DB_HOST") || "", port: parseInt(Deno.env.get("LEVELER_DB_PORT") || "", 10), username: Deno.env.get("LEVELER_DB_USER") || "", password: pass, db: Deno.env.get("LEVELER_DB_NAME") || "", timeout: 20000 });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") || (req.method === "POST" ? "register" : "ping");
  let cl: Client | null = null;
  try {
    if (mode === "setup") {
      if (url.searchParams.get("key") !== (Deno.env.get("DEFECT_SETUP_KEY") || "")) return json({ ok: false, error: "key" }, 403);
      cl = await db();
      await cl.execute(`CREATE TABLE IF NOT EXISTS defect_image ( id BIGINT NOT NULL AUTO_INCREMENT, line VARCHAR(20) NOT NULL, coil_id VARCHAR(50) NOT NULL, box INT NULL, defect_type VARCHAR(20) NOT NULL, captured_at DATETIME NOT NULL, file_path VARCHAR(255) NOT NULL, file_count INT NOT NULL DEFAULT 1, uploader VARCHAR(50) NULL, memo VARCHAR(500) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id), INDEX idx_coil (coil_id), INDEX idx_captured (captured_at), INDEX idx_line_type (line, defect_type) ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      const chk = (await cl.query(`SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema='ohsung' AND table_name='defect_image'`)) as any[];
      const cols = (await cl.query(`SELECT COLUMN_NAME c, COLUMN_TYPE t FROM information_schema.columns WHERE table_schema='ohsung' AND table_name='defect_image' ORDER BY ORDINAL_POSITION`)) as any[];
      return json({ ok: true, tableExists: chk[0]?.n, columns: cols });
    }

    if (mode === "register") {
      let body: any = {}; try { body = await req.json(); } catch (_e) { return json({ ok: false, error: "JSON body" }, 400); }
      const line = (body.line || "").trim(), coil_id = (body.coil_id || "").trim(), defect_type = (body.defect_type || "").trim();
      const captured_at = (body.captured_at || "").trim();
      const box = body.box == null || body.box === "" ? null : num(body.box);
      const file_path = (body.file_path || "").trim();
      const file_count = num(body.file_count) || 0;
      if (!line || !coil_id || !defect_type || !captured_at) return json({ ok: false, error: "필수값 누락 (line, coil_id, defect_type, captured_at)" }, 400);
      if (TYPES.indexOf(defect_type) < 0) return json({ ok: false, error: "defect_type는 scratch/flatness/thickness" }, 400);
      if (!file_path) return json({ ok: false, error: "file_path 필요 (OCR 개발서버 업로드 후 반환값)" }, 400);
      cl = await db();
      await cl.execute(`INSERT INTO defect_image (line, coil_id, box, defect_type, captured_at, file_path, file_count, uploader, memo) VALUES (?,?,?,?,?,?,?,?,?)`, [line, coil_id, box, defect_type, captured_at, file_path, file_count, (body.uploader || "").trim() || null, (body.memo || "").trim() || null]);
      const idr = (await cl.query(`SELECT LAST_INSERT_ID() id`)) as any[];
      return json({ ok: true, id: idr[0]?.id });
    }

    if (mode === "update") {
      let body: any = {}; try { body = await req.json(); } catch (_e) { return json({ ok: false, error: "JSON body" }, 400); }
      const id = num(body.id); if (!id) return json({ ok: false, error: "id 필요" }, 400);
      const sets: string[] = []; const args: unknown[] = [];
      if (body.defect_type != null) { const dt = String(body.defect_type).trim(); if (TYPES.indexOf(dt) < 0) return json({ ok: false, error: "defect_type는 scratch/flatness/thickness" }, 400); sets.push("defect_type = ?"); args.push(dt); }
      if (body.memo != null) { sets.push("memo = ?"); args.push(String(body.memo).trim() || null); }
      if (body.file_path != null) { const fp = String(body.file_path).trim(); if (!fp) return json({ ok: false, error: "file_path 빈값" }, 400); sets.push("file_path = ?"); args.push(fp); }
      if (body.box !== undefined) { sets.push("box = ?"); args.push(body.box == null || body.box === "" ? null : num(body.box)); }
      if (body.file_count != null) { sets.push("file_count = ?"); args.push(num(body.file_count) || 0); }
      if (body.captured_at != null) { const ca = String(body.captured_at).trim(); if (ca) { sets.push("captured_at = ?"); args.push(ca); } }
      if (!sets.length) return json({ ok: false, error: "변경할 필드 없음" }, 400);
      args.push(id);
      cl = await db();
      await cl.execute(`UPDATE defect_image SET ${sets.join(", ")} WHERE id = ?`, args);
      const row = (await cl.query(`SELECT id, line, coil_id, box, defect_type, DATE_FORMAT(captured_at,'%Y-%m-%d %H:%i') cap, file_path, file_count, memo FROM defect_image WHERE id = ?`, [id])) as any[];
      return json({ ok: true, id, row: row[0] || null });
    }

    if (mode === "delete") {
      let body: any = {}; try { body = await req.json(); } catch (_e) { /* allow query id */ }
      const id = num(body?.id) || num(url.searchParams.get("id"));
      if (!id) return json({ ok: false, error: "id 필요" }, 400);
      cl = await db();
      await cl.execute(`DELETE FROM defect_image WHERE id = ?`, [id]);
      return json({ ok: true, deleted: id });
    }

    if (mode === "list") {
      cl = await db();
      const line = url.searchParams.get("line") || ""; const dtype = url.searchParams.get("type") || ""; const coil = url.searchParams.get("coil") || ""; const box = url.searchParams.get("box") || "";
      const where: string[] = []; const args: unknown[] = [];
      if (line) { where.push("d.line = ?"); args.push(line); }
      if (dtype) { where.push("d.defect_type = ?"); args.push(dtype); }
      if (coil) { where.push("d.coil_id LIKE ?"); args.push("%" + coil + "%"); }
      if (box) { where.push("d.box = ?"); args.push(num(box)); }
      const w = where.length ? "WHERE " + where.join(" AND ") : "";
      const rows = (await cl.query(`SELECT d.id, d.line, d.coil_id, d.box, d.defect_type, DATE_FORMAT(d.captured_at,'%Y-%m-%d %H:%i') cap, d.file_path, d.file_count, d.uploader, d.memo, (SELECT l.BOXIDX FROM LEVELING_DATA l WHERE l.COIL_ID=d.coil_id AND l.\`TIMESTAMP\`<=d.captured_at ORDER BY l.\`TIMESTAMP\` DESC LIMIT 1) plc_box, (SELECT l.CUTLENSET FROM LEVELING_DATA l WHERE l.COIL_ID=d.coil_id AND l.\`TIMESTAMP\`<=d.captured_at ORDER BY l.\`TIMESTAMP\` DESC LIMIT 1) cut_len FROM defect_image d ${w} ORDER BY d.captured_at DESC LIMIT 300`, args)) as any[];
      return json({ ok: true, rows });
    }

    return json({ ok: true, pong: true, modes: ["setup", "register", "update", "delete", "list"], types: TYPES });
  } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e) }, 500); }
  finally { if (cl) try { await cl.close(); } catch (_e) { /* ignore */ } }
});
