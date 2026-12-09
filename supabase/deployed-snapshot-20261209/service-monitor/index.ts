// service-monitor: 각 서비스 생존을 서버 쪽에서 점검해 JSON으로 반환 (CORS 허용, 공개)
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Content-Type": "application/json" };

async function httpCheck(url: string, ms = 6000) {
  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { method: "GET", signal: ctrl.signal, redirect: "manual" });
    clearTimeout(timer);
    try { await res.body?.cancel(); } catch (_e) { /* ignore */ }
    return { status: "ok", code: res.status, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    clearTimeout(timer);
    const msg = String((e as Error)?.message || e);
    const timeout = msg.includes("abort") || msg.includes("timed out") || msg.includes("timeout") || msg.includes("deadline");
    return { status: timeout ? "unknown" : "down", code: 0, ms: Math.round(performance.now() - t0), err: msg.slice(0, 100) };
  }
}

async function tcpCheck(hostname: string, port: number, ms = 6000) {
  const t0 = performance.now();
  try {
    const conn = await Promise.race([
      Deno.connect({ hostname, port }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms)),
    ]) as Deno.Conn;
    conn.close();
    return { status: "ok", code: 1, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    const timeout = msg.includes("timeout") || msg.includes("timed out");
    return { status: timeout ? "unknown" : "down", code: 0, ms: Math.round(performance.now() - t0), err: msg.slice(0, 100) };
  }
}

async function tensionCheck() {
  const t0 = performance.now();
  try {
    const base = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const res = await fetch(`${base}/rest/v1/ai_tension_readings?select=captured_at&order=captured_at.desc&limit=1`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    const rows = await res.json();
    const last = Array.isArray(rows) && rows[0] ? rows[0].captured_at : null;
    if (!last) return { status: "unknown", code: 0, ms: Math.round(performance.now() - t0), detail: "기록 없음" };
    const mins = Math.round((Date.now() - new Date(last).getTime()) / 60000);
    return { status: mins <= 20 ? "ok" : "idle", code: 1, ms: Math.round(performance.now() - t0), mins, detail: mins <= 20 ? `수신중 (${mins}분 전)` : `대기 ${mins}분 (레벨러 정지 시 정상)` };
  } catch (e) {
    return { status: "unknown", code: 0, ms: Math.round(performance.now() - t0), err: String((e as Error)?.message || e).slice(0, 100) };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const t0 = performance.now();
  const [devserver, vision, saige, mariadb, airec, reset, vercel, tension] = await Promise.all([
    httpCheck("https://desktop-tdp9hrt.tail8d1b48.ts.net/det/36184", 8000),
    httpCheck("http://FACTORY-HOST.invalid:0/", 6000),
    httpCheck("http://FACTORY-HOST.invalid:0/admin/login", 6000),
    tcpCheck("FACTORY-HOST.invalid", 0, 6000),
    httpCheck("http://ohsung-ai.iptime.org:0/", 7000),
    httpCheck("http://ohsung-ai.iptime.org:12088/", 7000),
    httpCheck("https://ohsung-system.vercel.app/", 6000),
    tensionCheck(),
  ]);
  const services = [
    { key: "devserver", name: "개발서버 (이미지 프록시)", group: "인프라", addr: "desktop-tdp9hrt…ts.net", note: "/det · /levvid · /img (Funnel)", ...devserver },
    { key: "tension", name: "텐션 판독 (OCR)", group: "인프라", addr: "ocr_monitor → ai_tension_readings", ...tension },
    { key: "vision", name: "비전·품질 / 대시보드", group: "비전서버", addr: "FACTORY-HOST.invalid:0", ...vision },
    { key: "saige", name: "SAIGE VIMS", group: "비전서버", addr: ":0 /admin", ...saige },
    { key: "mariadb", name: "MariaDB", group: "비전서버", addr: ":0", ...mariadb },
    { key: "airec", name: "녹화 / AI 서버", group: "AI 서버", addr: "ohsung-ai.iptime.org:0", ...airec },
    { key: "reset", name: "길이리셋 서버", group: "AI 서버", addr: ":12088", ...reset },
    { key: "supabase", name: "Supabase", group: "클라우드", addr: "mnlnbwcbgfgftdgawanh.supabase.co", status: "ok", code: 200, ms: 0 },
    { key: "vercel", name: "Vercel 앱", group: "클라우드", addr: "ohsung-system.vercel.app", ...vercel },
  ];
  const body = { ok: true, ts: new Date().toISOString(), tookMs: Math.round(performance.now() - t0), services };
  return new Response(JSON.stringify(body), { headers: CORS });
});
