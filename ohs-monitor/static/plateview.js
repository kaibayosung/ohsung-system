/* 판 모양(위에서 본 판) 그림 — flat-3tab 「판 모양」 탭과 flat-tablet 이 같이 씀 (2026-12-10)
   데이터: /api/shape (개발 PC 레이저 실측 단면만 사용, 지어내지 않음)
   방향: 판 앞 끝(먼저 나간 쪽) = 오른쪽, 위 = sides[0](카메라 화면 왼쪽 가장자리), 아래 = sides[1] */
(function (G) {
  'use strict';
  const COL = ['#e9edf3', '#f3e2b3', '#f6c97a', '#ec9554', '#b3261e'];
  const INK = '#0f1e33', SEC = '#5c6478', BAD = '#b3261e', OKC = '#1e6b41';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const r1 = v => Math.round(v * 10) / 10;
  function lv(v, cuts) { const a = Math.abs(v); let k = 0; while (k < 4 && a >= cuts[k]) k++; return k; }
  function fmtV(v, d) { return (v >= 0 ? '' : '−') + Math.abs(v).toFixed(d.unit === 'mm' ? 1 : 1) + d.unit; }
  function meters(mm) { return (mm / 1000).toFixed(1) + 'm'; }

  /* 큰 그림: svg 요소에 그림. opts.W, opts.H = viewBox 크기(가로 기준 비율) */
  function render(svg, d, opts) {
    opts = opts || {};
    const W = opts.W || 826, H = opts.H || 446, small = W < 700;
    const X0 = small ? 54 : 70, X1 = W - (small ? 22 : 26), PW = X1 - X0;
    const TS = small ? 13 : 15;                       // 글자 크기
    const yb0 = small ? 70 : 86;                      // 위 가장자리 옆모습 기준선
    const Y0 = yb0 + 12, PH = H - Y0 - (small ? 92 : 106);
    const yb1 = Y0 + PH + (small ? 58 : 64), yR = Y0 + PH + (small ? 70 : 80);
    const cuts = d.levels, lim = cuts[3];
    const nb = d.grid.length, ng = d.grid[0].length;
    const amp = yb0 - (small ? 24 : 28);              // 옆모습 최대 높이(px)
    const vmax = Math.max(lim * 1.25, ...d.edge0.map(Math.abs), ...d.edge1.map(Math.abs), 0.001);
    const K = amp / vmax;
    const xOf = f => X0 + PW * (1 - f);               // f = 판 앞에서의 비율(0=앞 끝=오른쪽)
    const out = [];
    // 위 가장자리 옆모습
    const line = (arr, yb) => arr.map((v, i) => (i ? 'L' : 'M') + r1(xOf((i + 0.5) / nb)) + ' ' + r1(yb - Math.max(-10, v) * K)).join('');
    const e0bad = Math.max(...d.edge0.map(Math.abs)), e1bad = Math.max(...d.edge1.map(Math.abs));
    const c0 = lv(e0bad, cuts) >= 2 ? BAD : OKC, c1 = lv(e1bad, cuts) >= 2 ? BAD : OKC;
    out.push(`<text x="${X0}" y="${TS + 1}" font-size="${TS}" font-weight="900" fill="${INK}">${esc(d.sides[0])} 가장자리 — 옆에서 본 모양</text>`);
    out.push(`<text x="${X1}" y="${TS + 1}" font-size="${TS}" font-weight="700" fill="${c0}" text-anchor="end">${lv(e0bad, cuts) >= 2 ? '출렁임' : '평평'}</text>`);
    out.push(`<line x1="${X0}" x2="${X1}" y1="${r1(yb0 - lim * K)}" y2="${r1(yb0 - lim * K)}" stroke="${BAD}" stroke-width="1.5" stroke-dasharray="6 5"/>`);
    out.push(`<text x="${X0 - 6}" y="${r1(yb0 - lim * K + 4)}" font-size="${TS - 2}" font-weight="700" fill="${BAD}" text-anchor="end">기준</text>`);
    out.push(`<line x1="${X0}" x2="${X1}" y1="${yb0}" y2="${yb0}" stroke="#c9d2df" stroke-width="1.5"/>`);
    const l0 = line(d.edge0, yb0);
    if (c0 === BAD) out.push(`<path d="${l0}L${r1(xOf(1 - 0.5 / nb))} ${yb0}L${r1(xOf(0.5 / nb))} ${yb0}Z" fill="rgba(179,38,30,.14)"/>`);
    out.push(`<path d="${l0}" fill="none" stroke="${c0}" stroke-width="3.5" stroke-linejoin="round"/>`);
    // 판(위에서 본 모습)
    out.push(`<rect x="${X0 - 2}" y="${Y0 - 2}" width="${PW + 4}" height="${PH + 4}" rx="3" fill="#dfe4ec"/>`);
    const cw = PW / nb, chh = PH / ng;
    for (let i = 0; i < nb; i++) for (let g = 0; g < ng; g++) {
      const k = lv(d.grid[i][g], cuts);
      out.push(`<rect x="${r1(xOf((i + 1) / nb))}" y="${r1(Y0 + g * chh)}" width="${r1(cw + 0.6)}" height="${r1(chh + 0.6)}" fill="${COL[k]}"/>`);
    }
    out.push(`<rect x="${X0}" y="${Y0}" width="${PW}" height="${PH}" fill="none" stroke="${INK}" stroke-width="2.5"/>`);
    // 칸이 비었던 구간(앞뒤 값으로 채움) 표시
    // 단면이 없던 구간은 앞뒤 값으로 채움(빗금 표시는 화면이 어지러워 뺌 — 3구간 넘게 비면만 표시)
    if (d.have) { let run = 0; d.have.forEach((h, i) => { run = h ? 0 : run + 1; if (run === 4) for (let k = i - 3; k <= i; k++) out.push(`<rect x="${r1(xOf((k + 1) / nb))}" y="${Y0}" width="${r1(cw)}" height="${PH}" fill="url(#pvHatch)" opacity=".6"/>`); else if (run > 4) out.push(`<rect x="${r1(xOf((i + 1) / nb))}" y="${Y0}" width="${r1(cw)}" height="${PH}" fill="url(#pvHatch)" opacity=".6"/>`); }); }
    // 옆 글씨
    const sideTxt = (txt, y, w) => txt.split(' ').map((t, k, a) => `<text x="${X0 - 8}" y="${y + (k - (a.length - 1) / 2) * (TS + 3)}" font-size="${TS - 1}" font-weight="${w}" fill="${INK}" text-anchor="end">${esc(t)}</text>`).join('');
    out.push(sideTxt(d.sides[0], Y0 + 22, 900), sideTxt('가운데', Y0 + PH / 2 + 5, 700), sideTxt(d.sides[1], Y0 + PH - 14, 900));
    out.push(`<path d="M${X1 + 6} ${Y0 + PH / 2 - 8}l${small ? 9 : 12} 8-${small ? 9 : 12} 8" fill="none" stroke="${SEC}" stroke-width="3"/>`);
    // 제일 높은 곳
    const M = d.max;
    const a = d.cross.findIndex(v => v != null), b = d.cross.length - 1 - [...d.cross].reverse().findIndex(v => v != null);
    const mx = r1(xOf((M.li + 0.5) / nb)), my = r1(Y0 + PH * Math.min(1, Math.max(0, (M.wi - a) / Math.max(1, b - a))));
    if (M.level >= 1) {
      out.push(`<line x1="${mx}" x2="${mx}" y1="${yb0 + 4}" y2="${yR}" stroke="${INK}" stroke-width="1.5" stroke-dasharray="4 4"/>`);
      out.push(`<circle cx="${mx}" cy="${my}" r="${small ? 17 : 22}" fill="none" stroke="${INK}" stroke-width="3.5"/>`);
      const tw = small ? 150 : 186, th = small ? 52 : 64, right = mx + 34 + tw < X1;
      const tx = right ? mx + (small ? 26 : 34) : mx - (small ? 26 : 34) - tw;
      const ty = Math.min(Y0 + PH - th - 6, Math.max(Y0 + 6, my - th / 2));
      out.push(`<rect x="${r1(tx)}" y="${r1(ty)}" width="${tw}" height="${th}" rx="10" fill="${INK}"/>`);
      out.push(`<text x="${r1(tx + 14)}" y="${r1(ty + (small ? 23 : 28))}" font-size="${small ? 16 : 20}" font-weight="900" fill="#fff">여기 제일 ${M.v >= 0 ? '높음' : '꺼짐'}</text>`);
      out.push(`<text x="${r1(tx + 14)}" y="${r1(ty + (small ? 43 : 53))}" font-size="${small ? 13 : 16}" font-weight="700" fill="#ffd9a8">판 앞에서 ${meters(M.fromFront)}</text>`);
      // 위 옆모습에 값
      const ev = M.zone === 1 ? null : (M.zone === 0 ? d.edge0 : d.edge1)[M.li];
      if (M.zone === 0) {
        const py = r1(yb0 - Math.max(-10, ev) * K);
        out.push(`<circle cx="${mx}" cy="${py}" r="6" fill="${BAD}" stroke="#fff" stroke-width="2"/>`);
        out.push(`<text x="${mx + 12}" y="${Math.max(TS + 18, py + 6)}" font-size="${small ? 16 : 19}" font-weight="900" fill="${BAD}">${fmtV(ev, d)}</text>`);
      }
    }
    // 아래 가장자리 옆모습
    out.push(`<text x="${X0}" y="${Y0 + PH + (small ? 20 : 24)}" font-size="${TS}" font-weight="900" fill="${INK}">${esc(d.sides[1])} 가장자리 — 옆에서 본 모양</text>`);
    out.push(`<text x="${X1}" y="${Y0 + PH + (small ? 20 : 24)}" font-size="${TS}" font-weight="700" fill="${c1}" text-anchor="end">${lv(e1bad, cuts) >= 2 ? '출렁임' : '평평'}</text>`);
    out.push(`<line x1="${X0}" x2="${X1}" y1="${yb1}" y2="${yb1}" stroke="#c9d2df" stroke-width="1.5"/>`);
    const K1 = Math.min(K, 22 / vmax);
    out.push(`<path d="${d.edge1.map((v, i) => (i ? 'L' : 'M') + r1(xOf((i + 0.5) / nb)) + ' ' + r1(yb1 - Math.max(-6, v) * K1)).join('')}" fill="none" stroke="${c1}" stroke-width="3.5" stroke-linejoin="round"/>`);
    if (M.level >= 1 && M.zone === 2) {
      const py = r1(yb1 - Math.max(-6, d.edge1[M.li]) * K1);
      out.push(`<circle cx="${mx}" cy="${py}" r="6" fill="${BAD}" stroke="#fff" stroke-width="2"/><text x="${mx + 12}" y="${py - 4}" font-size="${small ? 15 : 18}" font-weight="900" fill="${BAD}">${fmtV(d.edge1[M.li], d)}</text>`);
    }
    // 눈금자(판 앞 끝 = 0m, 오른쪽)
    out.push(`<line x1="${X0}" x2="${X1}" y1="${yR}" y2="${yR}" stroke="#9aa6b8" stroke-width="1.5"/>`);
    const Lm = d.len / 1000, step = Lm > 4 ? 1 : 0.5, ticks = [];
    for (let m = 0; m <= Lm + 1e-6; m += step) ticks.push(m);
    if (Lm - ticks[ticks.length - 1] > step * 0.35) ticks.push(Lm);
    ticks.forEach((m, k) => {
      const x = r1(xOf(m / Lm)), anc = m === 0 ? 'end' : (Math.abs(m - Lm) < 1e-6 ? 'start' : 'middle');
      const lab = m === 0 ? '앞 끝 0m' : (Math.abs(m - Lm) < 1e-6 ? '뒤 끝 ' + Lm.toFixed(1) + 'm' : m.toFixed(1) + 'm');
      const near = M.level >= 1 && Math.abs(x - mx) < (small ? 52 : 62);
      out.push(`<line x1="${x}" x2="${x}" y1="${yR}" y2="${yR + 7}" stroke="#9aa6b8" stroke-width="1.5"/>`);
      if (!near) out.push(`<text x="${x}" y="${yR + (small ? 21 : 23)}" font-size="${TS - 1}" font-weight="700" fill="${SEC}" text-anchor="${anc}">${lab}</text>`);
      void k;
    });
    if (M.level >= 1) {
      const bw = small ? 82 : 96;
      out.push(`<rect x="${r1(mx - bw / 2)}" y="${yR + 6}" width="${bw}" height="${small ? 19 : 21}" rx="6" fill="${INK}"/><text x="${mx}" y="${yR + (small ? 20 : 22)}" font-size="${TS - 1}" font-weight="900" fill="#fff" text-anchor="middle">앞에서 ${meters(M.fromFront)}</text>`);
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<defs><pattern id="pvHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(15,30,51,.18)" stroke-width="2"/></pattern></defs>` + out.join('');
  }

  /* 그 자리를 가로로 자른 모양(폭 방향 단면) */
  function cross(svg, d) {
    const W = 312, H = 104, X0 = 8, X1 = W - 8, yb = 72;
    const v = d.cross, idx = v.map((x, i) => x == null ? -1 : i).filter(i => i >= 0);
    if (!idx.length) { svg.innerHTML = ''; return; }
    const a = idx[0], b = idx[idx.length - 1], cuts = d.levels;
    const vm = Math.max(cuts[3] * 1.1, ...idx.map(i => Math.abs(v[i])));
    const K = 50 / vm, X = i => X0 + (X1 - X0) * (i - a) / Math.max(1, b - a);
    const p = idx.map((i, k) => (k ? 'L' : 'M') + r1(X(i)) + ' ' + r1(yb - Math.max(-14, v[i]) * K)).join('');
    const M = d.max, mx = r1(X(M.wi)), my = r1(yb - Math.max(-14, v[M.wi]) * K), bad = M.level >= 2;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<line x1="${X0}" x2="${X1}" y1="${yb}" y2="${yb}" stroke="#c9d2df" stroke-width="1.5"/>
      <line x1="${X0}" x2="${X1}" y1="${r1(yb - cuts[3] * K)}" y2="${r1(yb - cuts[3] * K)}" stroke="${BAD}" stroke-width="1" stroke-dasharray="5 4"/>
      <path d="${p}" fill="none" stroke="${bad ? BAD : SEC}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${mx}" cy="${my}" r="6" fill="${bad ? BAD : SEC}"/>
      <text x="${mx < W / 2 ? mx + 10 : mx - 10}" y="${Math.max(16, my - 6)}" font-size="16" font-weight="900" fill="${bad ? BAD : SEC}" text-anchor="${mx < W / 2 ? 'start' : 'end'}">${fmtV(v[M.wi], d)}</text>
      <text x="${X0}" y="${H - 4}" font-size="14" font-weight="700" fill="${INK}">${esc(d.sides[0])}</text>
      <text x="${X1}" y="${H - 4}" font-size="14" font-weight="700" fill="${INK}" text-anchor="end">${esc(d.sides[1])}</text>`;
  }

  /* 맨 위 띠(판정): 한줌 장비 판정(NG/가림)을 먼저, 없으면 실측 단계 */
  function verdict(d, plates) {
    const ps = (plates || []).filter(p => p.mv !== 0);
    const M = d && d.max, lvl = M ? M.level : 0;
    const side = M ? M.where.replace(' 가장자리', '') : '';
    const desc = M && lvl >= 1 ? (d.shape.startsWith('가장자리') ? side + ' ' + d.shape : d.shape) : '';
    if (ps.some(p => p.j === 'NG')) return { k: 'ng', bg: BAD, title: '불량', sub: desc || '장비 판정 불량' };
    if (!d || !d.n) return { k: 'none', bg: '#8a93a6', title: '기록 없음', sub: ps.some(p => p.j === 'OBSTRUCTION') ? '가림 — 다시 확인' : '' };
    if (lvl >= 4) return { k: 'ng', bg: BAD, title: '불량', sub: desc };
    if (lvl >= 2) return { k: 'warn', bg: '#c26a00', title: '주의', sub: desc };
    if (ps.length && ps.every(p => p.j === 'OBSTRUCTION')) return { k: 'obs', bg: '#6b7385', title: '판정 보류', sub: '가림 — 다시 확인' };
    return { k: 'ok', bg: '#1e7a46', title: '정상', sub: '판이 평평합니다' };
  }

  function tip(d) {
    if (!d || !d.max || d.max.level < 2) return '';
    const s = d.shape, side = d.max.where.replace(' 가장자리', '');
    if (s.includes('양쪽')) return '양쪽 가장자리가 모두 출렁임 → 롤 전체 압하를 확인하세요.';
    if (s.includes('물결') || s.includes('솟음') || s.includes('처짐')) return `${side}만 출렁임 → 그쪽 롤 상태를 확인하고 다음 판을 다시 보세요.`;
    if (s.includes('가운데')) return '가운데가 솟음 → 중앙부 압하를 확인하고 다음 판을 다시 보세요.';
    return '';
  }

  /* 띠 아이콘: 정상 = 체크, 나머지 = 경고 */
  function icon(k) { return k === 'ok' ? '<path d="M4 12.5l5 5L20 6.5"/>' : k === 'none' ? '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>' : '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>'; }

  G.PV = { COL, render, cross, verdict, tip, lv, fmtV, meters, icon };
})(window);
