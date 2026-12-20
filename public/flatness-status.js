// 레벨링 '한눈에 4칸' — 생산 · 속도 · 장비 · 품질
// 읽기 전용: leveling-status(그린ERP·PLC 요약), LEVELING_DATA(PLC 2초 기록, 분 단위로 묶음), flatness_plate(판정)
// 기준(가정, 바꿀 수 있음): 속도 = 이 박스 평균 판/분 ÷ 같은 규격 지난 평균. 90% 이상 정상, 70~90% 느림, 70% 미만 늦음.
(function (g) {
  const F = g.FLAT;
  const cache = { list: {}, detail: {}, plc: {} };
  const snap = g.LSNAP || { list: {}, detail: {}, plc: {} };
  const hm = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
  const sqlq = s => F.SQL(s);

  async function get(kind, key, fn) {
    if (cache[kind][key]) return cache[kind][key];
    try { const v = await fn(); cache[kind][key] = v; return v; }
    catch (e) { if (snap[kind] && snap[kind][key]) { cache[kind][key] = snap[kind][key]; cache[kind][key]._snap = 1; return cache[kind][key]; } throw e; }
  }
  const list = d => get('list', d, () => F.J(`${F.FN}/leveling-status?mode=list&date=${d}`).then(j => ({ done: (j.done || []).map(x => ({ coil: x.coil, s: x.start, e: x.end, w: x.weight, n: x.sheets })), running: j.running ? { coil: j.running.coil, w: j.running.weight } : null, waiting: (j.waiting || []).length })));
  const detail = (c, d) => get('detail', c + '|' + d, () => F.J(`${F.FN}/leveling-status?mode=detail&coil=${encodeURIComponent(c)}&date=${d}`).then(j => ({ baseSpm: j.baseSpm, baseLoad: j.baseLoad, baseTen: j.baseTension, baseN: j.baseN, s: j.start, e: j.end, sheets: j.sheets, boxes: (j.boxes || []).map(b => ({ n: b.n, s: b.s, e: b.e, spm: b.spm, load: b.load, ten: b.tension, sheets: b.sheets, flatDef: b.flatDef, scratch: b.scratch, runMin: b.runMin, spanMin: b.spanMin })) })));
  // 오늘(실시간)은 1분마다 새로 읽음
  const plc = async (d, live) => { if (live) { const k = Math.floor(Date.now() / 60000); if (F.st.plc[d] && F.st.plc[d]._k !== k) delete F.st.plc[d]; const v = await F.plcMinutes(d); if (v) v._k = k; return v; } return F.plcMinutes(d); };

  // rows = 이 코일 판 기록(지금까지), at = 'YYYY-MM-DD HH:MM'
  async function compute(coil, rows, at, live) {
    const d = at.slice(0, 10), t = hm(at.slice(11, 16));
    const [L, D, P] = await Promise.all([list(d).catch(() => null), detail(coil, d).catch(() => null), plc(d, live).catch(() => null)]);
    const out = { at, live, snap: !!((L && L._snap) || (D && D._snap) || (P && P._snap)) };

    // ① 생산 — 판 수는 PLC 절단 수(장비 측정 기록 수 아님). 진행 중 박스는 시간 비율로 어림
    let curCut = null;
    if (D && D.boxes.length) { curCut = 0; for (const b of D.boxes) { if (!b.s || !b.e || !b.sheets) continue; const s0 = hm(b.s), e0 = hm(b.e); if (t >= e0) curCut += b.sheets; else if (t > s0) curCut += Math.round(b.sheets * (t - s0) / Math.max(1, e0 - s0)); } }
    if (L) {
      const done = L.done.filter(x => x.e && hm(x.e) <= t && x.coil !== coil);
      const tons = done.reduce((a, x) => a + (x.w || 0), 0) / 1000;
      const sheets = done.reduce((a, x) => a + (x.n || 0), 0);
      out.prod = { lvl: 'info', big: `완료 ${done.length}코일 · 진행 1`, sub: [done.length ? `끝난 코일 ${tons.toFixed(1)}톤 · ${F.fmt(sheets)}장` : '', curCut != null ? `지금 코일 약 ${F.fmt(curCut)}장 절단(PLC)` : ''].filter(Boolean).join(' · ') || '—', more: live ? `대기 ${L.waiting}코일` : `그날 전체 ${L.done.length}코일`, why: '그린ERP·PLC 작업 기록(그날 끝난 코일)' };
    } else out.prod = { lvl: 'na', big: '—', sub: '작업 기록 연결 안 됨' };

    // ② 속도 (같은 규격 평균 대비)
    const bx = D && D.boxes.length ? (D.boxes.find(b => b.s && b.e && hm(b.s) <= t && t <= hm(b.e)) || D.boxes.filter(b => b.s && hm(b.s) <= t).pop() || D.boxes[0]) : null;
    if (bx && D.baseSpm && bx.spm) {
      const r = bx.spm / D.baseSpm, p = Math.round(r * 100);
      const run = bx.spanMin ? Math.round(bx.runMin / bx.spanMin * 100) : null;
      out.speed = { lvl: r >= 0.9 ? 'ok' : r >= 0.7 ? 'warn' : 'bad', big: r >= 0.9 ? '정상' : r >= 0.7 ? `느림 ${100 - p}%` : `늦음 ${100 - p}%`,
        sub: `분당 ${bx.spm}장 · 같은 규격 평균 ${D.baseSpm}장`, more: run != null ? `박스 ${bx.n} 시간 중 실제로 돈 시간 ${run}%` : `박스 ${bx.n} 평균`, why: `같은 두께 지난 코일 ${D.baseN || ''}개 평균과 비교(박스 평균 속도)` };
    } else out.speed = { lvl: 'na', big: '—', sub: '속도 기록 없음' };

    // ③ 장비 — PLC 가동/멈춤, 부하·텐션, 평탄도 기록 끊김
    const issues = []; let lvl = 'ok', big = '가동 중', sub = '';
    const workedToday = rows.some(r => r[6].slice(0, 10) === d) || (F.st.stopped[coil] || []).some(r => r[6].slice(0, 10) === d);
    if ((!P || !P.last) && !workedToday) { lvl = 'na'; big = '작업 없음'; sub = '그날 라인 기록이 없습니다'; }
    else if (!P || !P.last) { lvl = 'bad'; big = 'PLC 기록 없음'; sub = '판 측정은 있는데 그날 PLC 기록이 비어 있습니다 · 수집 확인 필요'; }
    else {
      let stop = 0; for (let k = t; k > t - 240; k--) { const key = String(Math.floor(k / 60)).padStart(2, '0') + ':' + String(k % 60).padStart(2, '0'); if (P.mv[key]) break; stop++; }
      const plcEnd = hm(P.last);
      if (t > plcEnd + 3 && rows.length && hm(rows[rows.length - 1][6].slice(11, 16)) > plcEnd + 3) { lvl = 'bad'; big = 'PLC 기록 끊김'; sub = `${P.last} 뒤로 PLC 기록 없음 · 수집 확인 필요`; }
      else if (stop >= 2) { big = `멈춤 ${stop >= 240 ? '4시간+' : stop + '분'}`; lvl = stop >= 10 ? 'warn' : 'ok'; sub = '롤 속도 0 (PLC)'; }
      else sub = '롤이 돌고 있음 (PLC)';
      // 평탄도 기록 끊김: 최근 5분 중 3분 넘게 돌았는데 판 기록 0
      let moved = 0; for (let k = t - 4; k <= t; k++) { const key = String(Math.floor(k / 60)).padStart(2, '0') + ':' + String(k % 60).padStart(2, '0'); if (P.mv[key]) moved++; }
      const recent = rows.filter(r => { const m = hm(r[6].slice(11, 16)); return m > t - 5 && m <= t; }).length;
      if (moved >= 3 && !recent) { issues.push('평탄도 판 기록이 5분째 안 들어옴'); if (lvl === 'ok') lvl = 'warn'; }
    }
    if (bx && D.baseLoad && bx.load) { const dl = bx.load - D.baseLoad; if (Math.abs(dl) >= 15) { issues.push(`부하율 ${bx.load}% (평소 ${D.baseLoad}%)`); if (lvl === 'ok') lvl = 'warn'; } }
    if (bx && D.baseTen && bx.ten) { const r = bx.ten / D.baseTen; if (r < 0.7 || r > 1.3) { issues.push(`텐션 ${bx.ten} (평소 ${D.baseTen})`); if (lvl === 'ok') lvl = 'warn'; } }
    const last20 = rows.slice(-20), ob = last20.filter(r => r[2] === 2).length;
    if (last20.length >= 10 && ob / last20.length >= 0.4) { issues.push(`평탄도 장비 판정 불가 ${Math.round(ob / last20.length * 100)}% (최근 ${last20.length}장)`); if (lvl === 'ok') lvl = 'warn'; }
    out.equip = { lvl, big: issues.length && lvl !== 'bad' && big === '가동 중' ? '확인 필요' : big, sub: issues.length ? issues.join(' · ') : sub, more: issues.length ? sub : (bx ? `부하 ${bx.load ?? '—'}% · 텐션 ${bx.ten ?? '—'}` : ''), why: 'PLC 롤 속도·부하율, 언코일러 텐션, 평탄도 장비 기록 흐름' };

    // ④ 품질 — 최근 30장 확인 필요 비율, 같은 자리 반복, 비전 경보
    const r30 = rows.slice(-30).filter(r => r[2] !== 2), ng30 = r30.filter(r => r[2] === 1);
    const allJ = rows.filter(r => r[2] !== 2), ngAll = allJ.filter(r => r[2] === 1);
    const rate = r30.length ? ng30.length / r30.length : 0, rAll = allJ.length ? ngAll.length / allJ.length : 0;
    let rep = 0; const last10 = rows.slice(-10).filter(r => r[2] === 1);
    for (const a of last10) { const n = last10.filter(b => b[4] === a[4] && Math.abs(b[3] - a[3]) <= 40).length; rep = Math.max(rep, n); }
    let ba = 0, bb = 0; for (const c of F.prodCoils()) { if (c === coil) continue; const q = F.st.plates[c].filter(r => r[2] !== 2); ba += q.filter(r => r[2] === 1).length; bb += q.length; }
    const base = bb ? ba / bb : 0.23;
    const ql = rep >= 3 || (r30.length >= 10 && rate >= base * 2) ? 'bad' : rate >= base * 1.5 ? 'warn' : 'ok';
    const vis = bx && bx.sheets ? `비전 평탄 경보 100장당 ${Math.round(bx.flatDef / bx.sheets * 100)}건` : '';
    out.qual = { lvl: r30.length ? ql : 'na', big: r30.length ? (rep >= 3 ? '같은 자리 반복' : `확인 필요 ${Math.round(rate * 100)}%`) : '판정 없음',
      sub: r30.length ? `최근 ${r30.length}장 중 ${ng30.length}장 · 이 코일 ${Math.round(rAll * 100)}% · 평소 ${Math.round(base * 100)}%` : '최근 판이 모두 판정 불가', more: rep >= 3 ? `최근 10장에 같은 위치·같은 모양 ${rep}번` : vis, why: '평탄도 장비 판정(확인 필요 = 불량 확정 아님). 평소 = 다른 코일 평균. 평소의 1.5배 주의, 2배 또는 같은 자리 3번 반복 문제' };
    out.cut = curCut;
    return out;
  }

  const LV = { ok: ['정상', 'var(--ok)'], warn: ['주의', 'var(--warn)'], bad: ['문제', 'var(--ng)'], na: ['—', 'var(--ink3)'], info: ['진행', 'var(--acc)'] };
  function render(el, s, opt = {}) {
    const tile = (k, ic, name) => { const x = s[k] || { lvl: 'na', big: '—', sub: '' }; const l = LV[x.lvl];
      return `<div class="st4 ${x.lvl}" title="${F.esc(x.why || '')}"><div class="h"><span>${ic} ${name}</span><em style="color:${l[1]}">${x.lvl === 'ok' ? '●' : x.lvl === 'warn' ? '▲' : x.lvl === 'bad' ? '■' : x.lvl === 'info' ? '▶' : '○'} ${l[0]}</em></div><b>${F.esc(x.big)}</b><small>${F.esc(x.sub || '')}</small>${opt.compact ? '' : `<small class="m">${F.esc(x.more || '')}</small>`}</div>`; };
    el.innerHTML = tile('prod', '🏭', '생산') + tile('speed', '⏱', '속도') + tile('equip', '⚙', '장비') + tile('qual', '🔍', '품질');
  }
  F.status = { compute, render, cache };
})(window);
