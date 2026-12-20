/* 오성철강 평탄도 서비스 공통 모듈 (flatness-*.html 이 함께 씀)
   데이터 출처
   - 판별 판정: 비전서버 MariaDB flatness_plate (장비 개발사 laserline v2 판정) → Supabase 함수 leveler-explore?sql=
   - 코일·고객사·규격·박스: 그린ERP + PLC → Supabase 함수 leveling-status
   - 연결이 안 되면 flatness-snapshot.js(SNAP, 2026-12-20 아침 저장본)로 그립니다. 화면에 「저장본」이라고 표시합니다.
   captured_at 은 'Z'가 붙어 있지만 실제로는 한국 시각(벽시계)입니다. 그대로 글자로만 씁니다. */
(function (g) {
  const Q = new URLSearchParams(location.search);
  const FN = Q.get('fn') || 'https://mnlnbwcbgfgftdgawanh.supabase.co/functions/v1';
  // 고객사 이름: 직원 로그인(minister-auth.js → window.STAFF) 후 기본 표시, ?names=0 이면 가림, ?names=1 이면 항상 표시
  const showNames = () => Q.get('names') === '1' || (!!g.STAFF && Q.get('names') !== '0');
  const NOW_OVERRIDE = Q.get('now'); // 시험용

  async function J(u, ms) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 12000);
    try { const r = await fetch(u, { cache: 'no-store', signal: c.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); }
    finally { clearTimeout(t); }
  }
  const SQL = async q => { const d = await J(FN + '/leveler-explore?sql=' + encodeURIComponent(q)); if (!d.rows) throw new Error('no rows'); return d.rows; };

  const JUDGE = { OK: 0, NG: 1, OBSTRUCTION: 2 };
  // 판 1장 = [plate_seq, box, judge(0 OK/1 NG/2 판정불가), worst_x, worst_feature, score, 시각 'YYYY-MM-DD HH:MM:SS', segment, video_ms]
  const toRow = x => [x.s, x.b, JUDGE[x.j] ?? 2, x.wx, x.wf, Math.round((x.sc || 0) * 100) / 100, String(x.t).slice(0, 19).replace('T', ' '), x.g, x.v];

  const FEAT = {
    jump: ['단차', '높이가 갑자기 바뀌는 곳'],
    local_dev: ['국부 굴곡', '짧은 구간이 울퉁불퉁'],
    bow: ['휨', '판 전체가 활처럼 휨'],
    gap: ['선 끊김', '레이저 선이 끊겨 빈 곳'],
    edge_dev: ['가장자리 웨이브', '판 끝이 물결침'],
    resid: ['잔류 굴곡', '전체 모양에서 벗어남'],
  };
  const JL = ['양호', '불량 의심', '판정 불가'];
  const JC = ['ok', 'ng', 'ob'];

  // 폭 위치: 개발사 worst_x(카메라 그림 가로 픽셀, 실측 범위 35~707) → 0~100%.
  // 레드팀 1차: 이 값은 "판 폭"이 아니라 "카메라 화면" 기준이고 판 끝 위치를 모르므로 끝/가운데 판단은 하지 않습니다.
  const X0 = 35, X1 = 707;
  const wpct = wx => Math.max(0, Math.min(100, (wx - X0) / (X1 - X0) * 100));
  function zone(wx) {
    const p = wpct(wx);
    const t = p < 33 ? '화면 왼쪽' : p < 67 ? '화면 가운데' : '화면 오른쪽';
    return { k: t, t, p: Math.round(p) };
  }
  const isEdge = () => false;
  // 판 번호: 장비 plate_seq는 녹화 구간(segment)마다 0부터 다시 세므로 쓰지 않고, 코일 안 기록 순서(r[9], 1부터)를 씁니다
  const pno = r => r[9] ?? (r[0] + 1);
  const numberRows = ps => { ps.forEach((r, i) => { r[9] = i + 1; }); return ps; };
  const normCo = s => String(s || '').replace(/\(주\)|㈜|주식회사|\(유\)/g, '').trim();
  function maskName(s) {
    if (!s) return '—';
    if (showNames()) return s;
    const core = normCo(s);
    if (core.toUpperCase() === 'HANZOOM') return '장비 개발사(시험)';
    return core.slice(0, 2) + '○○';
  }
  function widthMM(spec) {
    // 가공규격 '0.77X4XC' → 폭 4자(1219mm), '0.582X970.6XC' → 970.6mm
    const m = String(spec || '').split(/x/i); const w = parseFloat(m[1]);
    if (!w) return null; if (w < 10) return Math.round(w * 304.8); return w;
  }

  function summarize(rows) {
    const n = rows.length; let ok = 0, ng = 0, ob = 0;
    for (const r of rows) { if (r[2] === 0) ok++; else if (r[2] === 1) ng++; else ob++; }
    return { n, ok, ng, ob };
  }

  const st = { live: false, at: null, coils: {}, plates: {}, stopped: {}, plc: {}, err: null };

  // PLC 분 단위 가동 기록(LEVELING_DATA, SPEEDPPS>0). 'Z'가 붙어도 한국 시각. 연결이 안 되면 저장본(LSNAP)
  async function plcMinutes(d) {
    if (st.plc[d]) return st.plc[d];
    const n = new Date(d + 'T00:00:00Z'); n.setUTCDate(n.getUTCDate() + 1); const d2 = n.toISOString().slice(0, 10);
    try {
      const r = await SQL(`SELECT DATE_FORMAT(TIMESTAMP,'%H:%i') m, MAX(SPEEDPPS>0) mv FROM LEVELING_DATA WHERE TIMESTAMP>='${d}' AND TIMESTAMP<'${d2}' GROUP BY m ORDER BY m`);
      const mv = {}; r.forEach(x => { if (+x.mv) mv[x.m] = 1; });
      st.plc[d] = { mv, first: r[0] ? r[0].m : null, last: r.length ? r[r.length - 1].m : null };
    } catch (e) { const s = g.LSNAP && g.LSNAP.plc && g.LSNAP.plc[d]; if (s) st.plc[d] = Object.assign({ _snap: 1 }, s); else return null; }
    return st.plc[d];
  }
  const mm = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  const key = k => String(Math.floor(k / 60)).padStart(2, '0') + ':' + String(k % 60).padStart(2, '0');
  // 이 시각(앞뒤 1분)에 롤이 돌았나. PLC 기록이 없는 날·시각이면 null(모름)
  function moving(ts) {
    const P = st.plc[ts.slice(0, 10)]; if (!P || !P.last) return null;
    const t = mm(ts.slice(11, 16)); if (t < mm(P.first) - 1 || t > mm(P.last) + 1) return null;
    return !!(P.mv[key(t - 1)] || P.mv[key(t)] || P.mv[key(t + 1)]);
  }
  // 레드팀 3차: 장비는 라인이 멈춰 있어도 레이저 밑에 서 있는 판을 25초마다 다시 재서 '새 판'으로 남깁니다
  // (12/09 점심 11:44~13:08 PLC 정지 중에도 분당 2~3장). 멈춤 중 기록은 판 수·판정에서 빼고 따로 셉니다. ?raw=1 이면 뺌 없이.
  async function dropStopped() {
    if (Q.get('raw') === '1') return;
    const days = new Set(); for (const c of Object.keys(st.plates)) for (const r of st.plates[c]) days.add(r[6].slice(0, 10));
    await Promise.all([...days].map(plcMinutes));
    for (const c of Object.keys(st.plates)) {
      const keep = [], drop = [];
      for (const r of st.plates[c]) (moving(r[6]) === false ? drop : keep).push(r);
      if (drop.length) { st.stopped[c] = drop; st.plates[c] = keep; }
    }
    for (const c of Object.keys(st.plates)) if (!st.plates[c].length) delete st.plates[c];
  }

  async function loadAll(sinceDay) {
    if (g.STAFF_READY) await g.STAFF_READY; // 직원 로그인 뒤에 데이터를 그림
    const since = sinceDay || '2026-12-07';
    try {
      const rows = await SQL(`select id,captured_at t,plate_seq s,coil_id c,box_idx b,segment_id g,video_start_ms v,final_judge j,rule_score sc,worst_feature wf,worst_x wx from flatness_plate where captured_at>='${since}' order by id`);
      const P = {};
      for (const x of rows) (P[x.c] = P[x.c] || []).push(toRow(x));
      st.plates = P; st.live = true; st.at = new Date();
      st.coils = Object.assign({}, (g.SNAP && g.SNAP.coils) || {});
      // 저장본에 없는 새 코일은 ERP 정보를 가져옴
      const need = Object.keys(P).filter(c => !st.coils[c]);
      await Promise.all(need.map(async c => {
        const d = mainDay(P[c]);
        try { st.coils[c] = await coilMeta(c, d); } catch (e) { st.coils[c] = { date: d }; }
      }));
    } catch (e) {
      st.err = String(e); st.live = false;
      if (g.SNAP) { st.plates = g.SNAP.plates; st.coils = g.SNAP.coils; st.at = g.SNAP.at; }
    }
    // 저장본 행은 여러 화면이 같이 쓰므로 복사해서 자름
    for (const c of Object.keys(st.plates)) st.plates[c] = st.plates[c].map(r => r.slice());
    await dropStopped();
    for (const c of Object.keys(st.plates)) {
      const m = st.coils[c] = st.coils[c] || {};
      m.stopN = (st.stopped[c] || []).length; m.stopNg = (st.stopped[c] || []).filter(r => r[2] === 1).length;
      const ps = numberRows(st.plates[c]); m.first = ps[0][6]; m.last = ps[ps.length - 1][6];
      if (!m.date) m.date = mainDay(ps);
      Object.assign(m, { sum: summarize(ps), test: m.company === 'HANZOOM' || c === '0000000000', noErp: !m.company });
    }
    return st;
  }

  function mainDay(ps) { const h = {}; for (const r of ps) { const d = r[6].slice(0, 10); h[d] = (h[d] || 0) + 1; } return Object.keys(h).sort((a, b) => h[b] - h[a])[0]; }
  async function coilMeta(c, d) {
    const j = await J(`${FN}/leveling-status?mode=detail&coil=${encodeURIComponent(c)}&date=${d}`);
    return { date: d, company: j.company, spec: j.spec, thk: j.thk, weight: j.weight, sheets: j.sheets, start: j.start, end: j.end, setup: j.setup, ten: j.tenAvg, boxes: (j.boxes || []).map(b => ({ n: b.n, s: b.s, e: b.e, sheets: b.sheets, spm: b.spm, load: b.load, tension: b.tension, flatDef: b.flatDef, scratch: b.scratch, cut: b.cut })), flat: j.flat };
  }

  // 오늘(KST) 레벨링 진행 상황. 작업 없으면 null
  async function today() {
    const d = NOW_OVERRIDE ? NOW_OVERRIDE.slice(0, 10) : kstDay(0);
    try { const j = await J(`${FN}/leveling-status?mode=list&date=${d}`); return j; } catch (e) { return null; }
  }
  function kstDay(off) { const t = new Date(Date.now() + 9 * 3600e3 + (off || 0) * 864e5); return t.toISOString().slice(0, 10); }
  function kstNow() { const t = new Date(Date.now() + 9 * 3600e3); return t.toISOString().slice(0, 19).replace('T', ' '); }

  // 생산 코일(시험 코일 제외), 최근 순
  function prodCoils() {
    return Object.keys(st.plates).filter(c => !st.coils[c].test).sort((a, b) => st.coils[b].first.localeCompare(st.coils[a].first));
  }
  function allRows(filter) {
    const out = []; for (const c of Object.keys(st.plates)) { if (filter && !filter(c)) continue; for (const r of st.plates[c]) out.push([c, ...r]); } return out;
  }
  const fmt = n => (n == null ? '—' : Number(n).toLocaleString('ko-KR'));
  const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function sourceBadge(el) {
    if (!el) return;
    el.className = 'src ' + (st.live ? 'live' : 'snap');
    el.textContent = st.live ? '실데이터 연결됨' : '저장본 표시 중 (' + st.at + ')';
    el.title = st.live ? '비전서버 flatness_plate · 그린ERP · PLC 를 지금 읽었습니다' : '연결이 안 되어 2026-12-20 아침 저장본을 보여줍니다';
  }

  g.FLAT = { plcMinutes, moving, numberRows, pno, normCo, mainDay, FN, SQL, J, st, loadAll, coilMeta, today, prodCoils, allRows, summarize, zone, wpct, isEdge, FEAT, JL, JC, maskName, widthMM, fmt, pct, esc, kstDay, kstNow, sourceBadge, Q };
})(window);
