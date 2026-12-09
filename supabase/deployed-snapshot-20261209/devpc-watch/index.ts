// 개발 PC 멈춤 감시 (pg_cron 5분마다 호출)
// - /mon/health(레벨러 모니터) 와 /health(불량이미지 서비스) 확인, 실패하면 15초 뒤 한 번 더
// - 같은 문제가 두 번 연속(5~10분) 보이면 dashboard_sync_alerts 에 확정 기록 + 휴대폰 알림(ntfy)
// - 복구되면 기록 닫고 복구 알림.  알림을 누르면 비상 화면(Vercel)으로 이동
// ?dry=1 : 확인만(기록·알림 없음)   ?test=1 : 휴대폰 시험 알림 1건
const HOST = 'https://desktop-tdp9hrt.tail8d1b48.ts.net';
const FALLBACK = 'https://ohsung-system.vercel.app/flat-3d-live';
const TOPIC = Deno.env.get('NTFY_TOPIC') ?? ''; // REDACTED: Supabase 비밀값으로 설정
const SB = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

type Probe = { ok: boolean; ms: number; status: number; json?: Record<string, unknown>; err?: string };
async function once(url: string): Promise<Probe> {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
    const txt = await r.text();
    let json: Record<string, unknown> | undefined;
    try { json = JSON.parse(txt); } catch { /* */ }
    return { ok: r.status === 200 && json?.ok === true, ms: Date.now() - t0, status: r.status, json };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, status: 0, err: String(e).slice(0, 120) };
  }
}
async function probe(url: string): Promise<Probe> {
  const a = await once(url);
  if (a.ok) return a;
  await new Promise((s) => setTimeout(s, 15000));
  return await once(url);
}

const KINDS: Record<string, [string, string]> = {
  devpc_mon_down: ['개발 PC 레벨러 모니터(/mon) 응답 없음', '레벨러 모니터(/mon) 정상'],
  devpc_img_down: ['개발 PC 불량이미지 서비스 응답 없음', '불량이미지 서비스 정상'],
  devpc_db_down: ['개발 PC 모니터: 공장 DB 조회 실패', '공장 DB 조회 정상'],
  devpc_db_fallback: ['개발 PC 모니터: 공장 DB 직접 연결 실패 → Supabase 경유로 대체 중', '공장 DB 직접 연결 정상'],
};

async function push(title: string, message: string, priority: number, tags: string[]) {
  try {
    await fetch('https://ntfy.sh/', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ topic: TOPIC, title, message, priority, tags, click: FALLBACK }),
    });
  } catch { /* 알림 실패는 무시(기록은 남음) */ }
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  if (u.searchParams.get('test')) {
    await push('오성 개발 PC 감시 - 시험', '시험 알림입니다. 이 알림이 보이면 설정 완료.', 3, ['white_check_mark']);
    return Response.json({ ok: true, sent: true });
  }
  const [mon, img] = await Promise.all([probe(HOST + '/mon/health'), probe(HOST + '/health')]);
  const db = String(mon.json?.db ?? '');
  const bad: Record<string, boolean> = {
    devpc_mon_down: !mon.ok,
    devpc_img_down: !img.ok,
    devpc_db_down: mon.ok && db === 'down',
    devpc_db_fallback: mon.ok && (db === 'fallback' || db === 'explore'),
  };
  const snap = { mon: { ok: mon.ok, ms: mon.ms, status: mon.status, v: mon.json?.v ?? null, db, err: mon.err },
                 img: { ok: img.ok, ms: img.ms, status: img.status, err: img.err } };
  if (u.searchParams.get('dry')) return Response.json({ bad, snap });

  const r = await fetch(`${SB}/rest/v1/dashboard_sync_alerts?kind=like.devpc_*&resolved_at=is.null&select=id,kind,detail,created_at`, { headers: H });
  const open: { id: number; kind: string; detail: Record<string, unknown> | null; created_at: string }[] = r.ok ? await r.json() : [];
  const byKind = new Map(open.map((a) => [a.kind, a]));
  const opened: string[] = [], recovered: string[] = [];
  const now = new Date().toISOString();

  for (const kind of Object.keys(KINDS)) {
    const a = byKind.get(kind);
    if (bad[kind]) {
      if (!a) { // 처음 보임 → 대기(미확정) 기록, 다음 회차에도 같으면 확정·알림
        await fetch(`${SB}/rest/v1/dashboard_sync_alerts`, { method: 'POST', headers: H,
          body: JSON.stringify({ kind, message: KINDS[kind][0] + ' (확인 중)', detail: { confirmed: false, first: snap } }) });
      } else {
        const confirmed = a.detail?.confirmed === true;
        const body: Record<string, unknown> = { last_seen_at: now };
        if (!confirmed) { body.message = KINDS[kind][0]; body.detail = { ...(a.detail ?? {}), confirmed: true, last: snap }; opened.push(kind); }
        await fetch(`${SB}/rest/v1/dashboard_sync_alerts?id=eq.${a.id}`, { method: 'PATCH', headers: H, body: JSON.stringify(body) });
      }
    } else if (a) {
      await fetch(`${SB}/rest/v1/dashboard_sync_alerts?id=eq.${a.id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ resolved_at: now }) });
      if (a.detail?.confirmed === true) recovered.push(kind);
    }
  }

  const kst = new Date(Date.now() + 9 * 3600000);
  const hm = kst.toISOString().slice(11, 16);
  const night = kst.getUTCHours() >= 22 || kst.getUTCHours() < 6;
  if (opened.length) {
    const whole = opened.includes('devpc_mon_down') && opened.includes('devpc_img_down');
    const msg = whole ? '개발 PC 전체 응답 없음(전원·네트워크·Tailscale 확인)'
                      : opened.map((k) => KINDS[k][0]).join('\n');
    await push(`⚠ 개발 PC 이상 ${hm}`, msg + '\n눌러서 비상 화면(Vercel)으로', night ? 3 : 5, ['warning']);
  }
  if (recovered.length) {
    await push(`✅ 개발 PC 복구 ${hm}`, recovered.map((k) => KINDS[k][1]).join('\n'), 3, ['white_check_mark']);
  }
  return Response.json({ bad, opened, recovered, snap });
});
