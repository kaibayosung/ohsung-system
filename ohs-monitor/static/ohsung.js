/* 오성 통합 시스템 화면(2026-12-26). 자료·권한은 서버(one_sys.py)가 정하고, 여기는 보여 주기만 한다. 주소 = #오늘칸/값 */
"use strict";
const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)];
const main = $("#main"), nav = $("#nav"), dlg = $("#dlg"), tip = $("#tip"), toast = $("#toast");

// ── 글자 넣기: h`...${값}` 은 값을 언제나 글자로 바꿔 넣는다(그린ERP·사람이 적은 글에 태그가 있어도 안전)
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(esc).join("") : v == null || v === false ? "" : String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const h = (s, ...v) => new Safe(s.reduce((a, x, i) => a + esc(v[i - 1]) + x));

// ── 숫자·날짜 말
const LN = { s1: "슬리터 1", s2: "슬리터 2", lv: "레벨링" }, LK = ["s1", "s2", "lv"];
const LINKS = { s1: "slitter1-line", s2: "slitter2-line", lv: "leveling-line" };
const cm = n => Math.round(n).toLocaleString("ko-KR");
const ton = kg => kg == null ? "" : !kg ? "0" : kg / 1000 < 10 ? (kg / 1000).toFixed(1) : cm(kg / 1000);
const man = w => hide.on ? "•••" : cm(w / 1e4);
const WD = "일월화수목금토";
const wd = d => WD[new Date(d + "T12:00:00Z").getUTCDay()];
const md = d => d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : "";
const mdy = d => d ? (d.slice(0, 4) === me.day.slice(0, 4) ? "" : d.slice(0, 4) + "/") + md(d) : "";        // 해가 다르면 해까지
const long = d => `${+d.slice(5, 7)}월 ${+d.slice(8, 10)}일 ${wd(d)}요일`;
const move = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const hm = t => t ? t.slice(11, 16) : "";
const coilURL = c => "#coil/" + encodeURIComponent(c), custURL = c => "#cust/" + encodeURIComponent(c);

// ── 발표 모드: 같은 화면에서 고객·직원 이름, 금액, 코일 번호 뒷자리를 가린다. 그리기 직전에 글자를 바꾸므로 창·설명 글에도 똑같이 걸린다
const hide = { on: false, re: null, map: new Map() };
const cover = t => {
  if (hide.re) t = t.replace(hide.re, m => hide.map.get(m));
  if (/\d=\d/.test(t)) t = t.replace(/\(?[가-힣]{2,}[^\s,)]*\)?/g, "");       // 가공 규격 글에 적힌 최종 고객 이름
  return t.replace(/(?<![\w/.-])(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{5,}[a-z]*(?![\w/])/g, m => /^(20\d\d-|\d{4}-\d\d)/.test(m) ? m : m.slice(0, 3) + "••••");
};
function coverAll(root) {
  if (root.nodeType === 3) { const v = cover(root.data); if (v !== root.data) root.data = v; return; }
  if (root.nodeType !== 1 || /SCRIPT|STYLE/.test(root.tagName)) return;
  const w = document.createTreeWalker(root, 4); while (w.nextNode()) { const v = cover(w.currentNode.data); if (v !== w.currentNode.data) w.currentNode.data = v; }
  for (const e of [root, ...root.querySelectorAll("[data-tip],[aria-label],input")]) { for (const a of ["data-tip", "aria-label"]) { const v = e.getAttribute(a); if (v && cover(v) !== v) e.setAttribute(a, cover(v)); } if (e.matches("input") && e.value && cover(e.value) !== e.value) e.value = cover(e.value); }
}
const watch = new MutationObserver(l => l.forEach(m => { m.type === "characterData" ? coverAll(m.target) : m.addedNodes.forEach(coverAll); }));
async function setHide(on) {
  if (on) {
    const n = await api("names"), key = s => s.replace(/\(주\)|㈜|주식회사|\s/g, "");
    hide.map.clear(); const num = new Map();
    n.co.forEach(c => { const k = key(c); if (!num.has(k)) num.set(k, num.size + 1); hide.map.set(c, "고객 " + num.get(k)); });
    n.person.forEach((p, i) => hide.map.set(p, "직원 " + (i + 1)));
    if (me.login && me.name.length > 1) hide.map.set(me.name, "직원");
    const all = [...hide.map.keys()].sort((a, b) => b.length - a.length).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    hide.re = all.length ? new RegExp(all.join("|"), "g") : null;
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  } else { watch.disconnect(); hide.re = null; }
  hide.on = on; document.body.classList.toggle("cov", on);
  try { sessionStorage.setItem("one.hide", on ? "1" : ""); } catch { /* 저장이 막힌 브라우저 */ }
}

// ── 로그인: Supabase 직원 계정. 이 PC 서버에는 비밀번호를 보내지 않고 출입증(토큰)만 보낸다
let me = null, ses = null;
const KEY = "one.session";
try { ses = JSON.parse(sessionStorage.getItem(KEY) || localStorage.getItem(KEY) || "null"); } catch { ses = null; }
function keepSes(s, stay) {
  if (s) s = { a: s.access_token, r: s.refresh_token, t: Date.now() + s.expires_in * 1000, stay: !!stay };
  ses = s;
  sessionStorage.removeItem(KEY); localStorage.removeItem(KEY);
  if (s) (stay ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(s));
}
async function auth(kind, body, stay) {
  const r = await fetch(`${me.sb}/auth/v1/token?grant_type=${kind}`, { method: "POST", headers: { apikey: me.key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw Object.assign(new Error("login"), { status: r.status });
  keepSes(await r.json(), stay);
}
let renewing = null;
const renew = () => renewing ||= auth("refresh_token", { refresh_token: ses.r }, ses.stay).finally(() => { renewing = null; });

async function api(path, body) {
  for (let i = 0; ; i++) {
    if (ses && me && ses.t - Date.now() < 60000) {
      try { await renew(); } catch (e) { if (e.status) { keepSes(null); boot(); throw new Error("로그인이 끝났습니다. 다시 로그인해 주세요."); } }
    }
    const o = { headers: {} };
    if (ses) o.headers.Authorization = "Bearer " + ses.a;
    if (body) Object.assign(o, { method: "POST", body: JSON.stringify(body) }), Object.assign(o.headers, { "Content-Type": "application/json", "x-one": "1" });
    let r, j;
    try { r = await fetch("api/one/" + path, o); j = await r.json(); } catch { throw new Error("서버에 닿지 못했습니다. 인터넷과 접속 코드를 확인해 주세요."); }
    if (r.ok) return j;
    if (r.status === 401 && j.login && ses && !i && me) { ses.t = 0; continue; }
    if (r.status === 401 && j.login && ses) { keepSes(null); if (me) boot(); }
    throw Object.assign(new Error(j.error || "자료를 읽지 못했습니다."), { status: r.status });
  }
}

// ── 껍데기
const IC = {
  today: '<path d="M4 5h16v15H4zM4 10h16M8 3v4M16 3v4M8 15l3 2 5-4"/>', coil: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/>',
  prod: '<path d="M3 20V9l6 4V9l6 4V5h6v15zM7 17h2M13 17h2"/>', cust: '<path d="M3 21h18M5 21V5h9v16M14 9h5v12M8 9h3M8 13h3M8 17h3"/>',
  quality: '<circle cx="11" cy="11" r="7"/><path d="M16 16l5 5M8 11l2 2 4-4"/>', people: '<circle cx="9" cy="8" r="4"/><path d="M2 20c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 010 8M22 20c0-3-1-5-4-6"/>',
  money: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>', link: '<path d="M9 15l6-6M8 11l-3 3a4 4 0 006 6l3-3M16 13l3-3a4 4 0 00-6-6l-3 3"/>' };
const NM = { today: "오늘", coil: "코일", prod: "생산", cust: "고객", quality: "품질", people: "사람", money: "돈", link: "연결" };
let page = "today", arg = "", count = 0, seq = 0, timer = 0;

function drawNav() {
  const over = me.pages.length > 5 ? me.pages.filter(p => !["today", "prod", "coil", "cust"].includes(p)) : [];
  nav.innerHTML = h`<div class="brand">오성철강<br>통합 시스템</div>
  ${me.pages.map(p => h`<a class="m ${over.includes(p) ? "ov" : ""}" href="#${p}" ${p === page ? new Safe('aria-current="page"') : ""}>${icon(p)}${NM[p]}${p === "today" && count ? h`<span class="cnt" aria-label="지금 볼 일 ${count}건">${count}</span>` : ""}</a>`)}
  <button class="m mo ${over.includes(page) ? "on" : ""}" data-a="menu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>${over.includes(page) ? NM[page] : "더보기"}</button>
  <div class="me"><b>${me.login ? me.name : "현장 화면"}</b><span class="sub">${me.login ? me.roleName : "로그인하지 않음"}</span>${meBtn()}${toolBtn()}</div>`;
}
const toolBtn = () => h`<a class="btn" href="#tv">큰 화면</a>${me.pages.includes("cust") ? h`<button class="btn" data-a="hide" aria-pressed="${hide.on}">${hide.on ? "발표 모드 켜짐" : "발표 모드"}</button>` : ""}`;
const icon = p => h`<svg viewBox="0 0 24 24" aria-hidden="true">${new Safe(IC[p])}</svg>`;
const meBtn = () => h`<button class="btn" data-a="${me.login ? "logout" : "login"}">${me.login ? "로그아웃" : "직원 로그인"}</button>`;
const head = (t, sub, right) => h`<div class="top"><div><h1>${t}</h1>${sub ? h`<p>${sub}</p>` : ""}</div>${right ? h`<div class="r">${right}</div>` : ""}</div>`;
const none = t => h`<p class="none">${t}</p>`;
const lateBar = late => late ? h`<div class="bar">방금 새로 읽지 못해 조금 전 자료를 보여 드리고 있습니다.</div>` : "";

async function go(quiet, force) {
  const [p, ...a] = location.hash.slice(1).split("/");
  let v = ""; try { v = decodeURIComponent(a.join("/")); } catch { /* 주소가 깨졌으면 빈 값 */ }
  const next = me.pages.includes(p) ? p : p === "tv" || p === "roles" && me.admin ? p : "today";
  const n = ++seq, moved = next !== page || v !== arg;
  page = next; arg = next === p ? v : "";
  clearTimeout(timer); document.body.classList.toggle("tv", page === "tv");
  if (!quiet) { hideTip(); drawNav(); if (moved || !main.firstElementChild) main.innerHTML = h`<p class="wait">불러오는 중입니다</p>`; }
  try {
    const out = await VIEW[page](arg);
    if (n !== seq) return;
    if (!quiet || force || !busy()) { const y = scrollY; main.innerHTML = out; if (!quiet && moved) scrollTo(0, 0); else scrollTo(0, y); AFTER[page]?.(); drawNav(); }
  } catch (e) {
    if (n !== seq) return;
    console.warn(e);
    if (!quiet) main.innerHTML = h`${head(NM[page] || "")}<div class="card"><p class="b">${e.message}</p><p style="margin-top:12px"><button class="btn" data-a="again">다시 읽기</button></p></div>`;
  }
  if (["today", "prod"].includes(page) || page === "tv" && !arg) timer = setTimeout(tick, page === "today" && T?.first ? 4000 : 30000);
}
const tick = () => document.hidden || busy() ? timer = setTimeout(tick, 5000) : go(true);
const busy = () => dlg.open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || $("details[open]", main);

// ── 막대 그림(쌓은 막대). rows=[{x,label,v:{key:값},tip,fx}], keys=[[키,이름,색]]
function bars(rows, keys, unit, height = 170) {
  const max0 = Math.max(1, ...rows.map(r => Math.max(r.fx || 0, keys.reduce((a, [k]) => a + (r.v[k] || 0), 0))));
  const st = (max0 < 20 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map(m => m * 10 ** Math.floor(Math.log10(max0 / 2))).find(x => x * 2 >= max0) || max0, max = st * 2;
  const f = x => +x.toFixed(1) === Math.round(x) ? cm(x) : x.toFixed(1);
  return h`<div class="chart"><div class="ax" style="height:${height + 13}px"><span>${f(max)}</span><span>${f(max / 2)}</span><span>0</span></div>
  <div class="plot" style="height:${height}px">${rows.map(r => h`<button type="button" class="col" data-tip="${r.tip}" aria-label="${r.tip}">${keys.filter(([k]) => r.v[k] > 0).map(([k, , c]) => h`<i class="${c}" style="height:${(r.v[k] / max * 100).toFixed(2)}%"></i>`)}${r.fx ? h`<span class="fx" style="bottom:${(r.fx / max * 100).toFixed(2)}%"></span>` : ""}</button>`)}</div>
  <div class="xs">${rows.map(r => h`<span>${r.label || ""}</span>`)}</div></div>`;
}
const legend = (keys, more) => h`<div class="lg">${keys.map(([, n, c]) => h`<span><span class="dot ${c}"></span>${n}</span>`)}${more || ""}</div>`;
const table = (hd, rows) => h`<details><summary>표로 보기</summary><div class="tw"><table><thead><tr>${hd.map((x, i) => h`<th class="${i ? "n" : ""}">${x}</th>`)}</tr></thead><tbody>${rows.map(r => h`<tr>${r.map((x, i) => h`<td class="${i ? "n" : ""}">${x}</td>`)}</tr>`)}</tbody></table></div></details>`;
const LKEY = LK.map(k => [k, LN[k], "c-" + k]);
const every = (n, k) => i => (n - 1 - i) % k === 0;

// ── 화면들
const VIEW = {}, AFTER = {};
let T = null;                       // 오늘 화면 자료(단추가 씀)
const LV = { now: ["지금", "bad"], today: ["오늘 안에", "warn"], week: ["이번 주", "acc"] };

const STATE = { run: ["돌고 있음", "ok"], stop: ["멈춰 있음", "warn"], off: ["꺼짐", ""], rest: ["쉬는 날", ""], none: ["신호 연결 전", ""] };
const lineState = (l, off) => off ? "rest" : l.k === "s1" ? "none" : !l.now?.on ? "off" : l.now.run ? "run" : "stop";
function taskRow(t) {
  return h`<details class="task" data-k="${t.key}"><summary><span class="mk ${LV[t.lv][1]}"></span><span class="tt">${t.t}</span>${t.who ? h`<span class="pill acc">${me.roles[t.who]}</span>` : ""}${t.days > 0 ? h`<span class="pill">${t.days}일째</span>` : ""}</summary>
  <div class="in"><p>${t.why}${t.from ? ` (${t.from} 님이 적음)` : ""}</p>${t.do ? h`<p class="b">할 일: ${t.do}</p>` : ""}${t.note ? h`<p>메모: ${t.note} <span class="sub">(${t.noteBy}, ${md(t.noteAt)})</span></p>` : ""}
  <div class="act"><button class="btn p" data-a="done">확인함</button><button class="btn" data-a="more">맡기기·미루기</button>${t.rows ? h`<button class="btn" data-a="rows">목록 ${t.rows.length}건</button>` : ""}${t.page ? h`<a class="btn" href="#${t.page}${t.arg ? "/" + encodeURIComponent(t.arg) : ""}">보러 가기</a>` : ""}</div></div></details>`;
}
VIEW.today = async () => {
  const d = T = await api("today"), f = d.flow, isT = d.day === d.today;
  count = d.tasks.filter(t => t.lv === "now").length;
  const L = d.lines, sum = k => L.reduce((a, l) => a + l[k], 0), done = sum("done"), left = isT && !d.off ? sum("run") + sum("wait") : 0, all = done + left;
  const line = l => { const st = STATE[lineState(l, d.off)], lf = left ? l.run + l.wait : 0, t = l.done + lf;
    return h`<a class="ln" href="#prod"><span class="nm"><span class="dot c-${l.k}"></span>${l.n}</span><span class="pill ${st[1]}">${st[0]}</span><span class="num"><b>${l.done}</b>${lf ? ` / ${t}` : "건"}</span><span class="tr"><i class="c-${l.k}" style="width:${(left ? (t ? l.done / t : 0) : l.done / (Math.max(...L.map(q => q.done)) || 1)) * 100}%"></i></span></a>`; };
  const fact = (t, v, u, href) => h`<${new Safe(href ? `a href="${href}"` : "div")}><span>${t}</span><b>${v}<small>${u}</small></b></${new Safe(href ? "a" : "div")}>`;
  const urgent = d.tasks.filter(t => t.lv !== "week"), week = d.tasks.filter(t => t.lv === "week");
  return h`<div class="day"><b>${long(isT ? d.day : d.today)}</b>${d.off ? ` ${d.off}` : d.sync && !d.sync.startsWith(d.today) ? ` 그린ERP 자료 ${md(d.sync)} ${hm(d.sync)}` : ""}</div>${lateBar(d.late)}
  <section class="card hero"><div class="two"><div><span>${d.off ? `${md(d.day)}에 끝낸 일` : "오늘 끝낸 일"}</span><b class="huge">${done}<small>건</small></b></div>${left ? h`<div class="rt"><span>남은 일</span><b class="huge dim">${left}<small>건</small></b></div>` : ""}</div>${left ? h`<div class="tr big2"><i style="width:${(all ? done / all * 100 : 0).toFixed(1)}%"></i></div>` : ""}</section>
  <section class="lines">${L.map(line)}</section>
  <section class="card tl"><div class="h"><h2>${urgent.length ? h`지금 처리할 일 <em>${urgent.length}</em>` : d.first ? "처리할 일을 찾는 중입니다" : "지금 처리할 일이 없습니다"}</h2><div class="r"><button class="lnk" data-a="new">할 일 적기</button></div></div>
  ${urgent.map(taskRow)}${week.length ? h`<details class="wk"><summary>이번 주에 볼 일 ${week.length}건</summary>${week.map(taskRow)}</details>` : ""}${d.blind.length ? h`<p class="warnline" style="margin-top:12px">읽지 못한 자료: ${d.blind.join(", ")}</p>` : ""}</section>
  ${f ? h`<section class="card facts">${fact("들어옴", f.in[0], "코일")}${fact("새 지시", f.new[0], "건")}${fact("나감", f.out[0], "건")}${fact("창고", f.stock[0], "코일")}${fact("못 나간 코일", f.uns[0], "개", "#cust")}${d.money ? fact("이번 달 매출", man(d.money.sum), "만 원", "#money") : ""}</section>` : ""}`;
};

VIEW.prod = async date => {
  const d = await api("prod" + (date ? "?date=" + encodeURIComponent(date) : "")), live = d.day === d.today;
  const job = r => h`<details class="job"><summary><b>${r.coil}</b><span class="sub">${r.cu}</span>${r.since && r.since < d.day && r.st !== "done" ? h`<span class="pill warn">${md(r.since)}부터</span>` : ""}<span class="rt">${r.st === "done" ? hm(r.b) : `${ton(r.kg)}톤`}</span></summary>
  <div class="in"><p>${r.spec} · ${ton(r.kg)}톤</p><p>${r.rule}</p>${r.memo && !hide.on ? h`<p class="warnline">${r.memo}</p>` : ""}<p><a href="${coilURL(r.coil)}">이 코일 기록 보기</a></p></div></details>`;
  const more = (a, n, w) => h`${a.slice(0, n).map(job)}${a.length > n ? h`<details class="wk"><summary>${w} ${a.length - n}건 더</summary>${a.slice(n).map(job)}</details>` : ""}`;
  const rows = d.hist.map((x, i) => ({ v: x, label: every(d.hist.length, 5)(i) ? md(x.d) : "", tip: `${long(x.d)}\n${LK.map(k => `${LN[k]} ${x[k] || 0}건`).join("\n")}` }));
  return h`${head("생산", `${long(d.day)}${d.off ? `, 오늘은 ${d.off}` : live ? ", 오늘" : ""}`, h`<a class="btn" href="#prod/${move(d.day, -1)}" aria-label="하루 앞">◀</a><input type="date" id="pd" value="${d.day}" max="${d.today}" aria-label="날짜"><a class="btn" href="#prod/${d.day < d.today ? move(d.day, 1) : d.day}" aria-label="하루 뒤">▶</a><a class="btn" href="#prod">오늘</a>`)}${lateBar(d.late)}
  <div class="grid g3">${LK.map(k => { const a = d.rows.filter(r => r.line === k), by = s => a.filter(r => r.st === s), run = by("run"), wait = by("wait"), done = by("done").sort((x, y) => y.b < x.b ? -1 : 1);
    return h`<section class="card"><div class="colh"><span class="dot c-${k}" style="margin:0"></span><h2>${LN[k]}</h2><a class="sm" href="${LINKS[k]}">라인 화면</a></div>
    <div class="two"><div><span>끝남</span><b class="big">${done.length}<small>건</small></b></div>${live ? h`<div class="rt"><span>남음</span><b class="big dim">${run.length + wait.length}<small>건</small></b></div>` : ""}</div>
    ${run.length ? h`<p class="sec">지금</p>${run.map(job)}` : ""}${wait.length ? h`<p class="sec">다음</p>${more(wait, 3, "기다리는 일")}` : ""}${done.length ? h`<p class="sec">끝난 일</p>${more(done, 3, "끝난 일")}` : ""}${k === "s1" && !done.length ? h`<p class="sub sm" style="margin-top:12px">완료를 누른 기록이 없습니다. 일을 안 했다는 뜻은 아닙니다.</p>` : a.length ? "" : none("이날 기록이 없습니다.")}</section>`; })}</div>
  <section class="card"><div class="h"><h2>날마다 끝난 건수</h2><div class="r">${legend(LKEY)}</div></div>${bars(rows, LKEY, "건")}${table(["날짜", ...LK.map(k => LN[k])], [...d.hist].reverse().map(x => [`${md(x.d)} ${wd(x.d)}`, ...LK.map(k => x[k] || 0)]))}</section>`;
};
AFTER.prod = () => { $("#pd").onchange = e => { if (e.target.value) location.hash = "prod/" + e.target.value; }; };

const findBox = v => h`<form class="find" id="ff"><input name="q" value="${v || ""}" placeholder="코일 번호 일부" aria-label="코일 번호" autocomplete="off" autocapitalize="characters" spellcheck="false"><button class="btn p">찾기</button></form>`;
const memoBox = (a, kind, key) => h`<section class="card"><div class="h"><h2>메모</h2></div>${a.length ? a.map(m => h`<div class="memo"><p>${m.body}</p><p class="sub sm">${m.by}, ${md(m.at)} ${hm(m.at)} <button class="lnk" data-a="memo-end" data-id="${m.id}" data-kind="${kind}">지우기</button></p></div>`) : h`<p class="sub">아직 없습니다.</p>`}
  <form class="addm" id="mf" data-kind="${kind}" data-key="${key}"><input name="body" maxlength="300" placeholder="남길 말" aria-label="메모"><button class="btn">남기기</button></form></section>`;
let recent = []; try { recent = JSON.parse(localStorage.getItem("one.recent") || "[]"); } catch { recent = []; }
VIEW.coil = async q => {
  if (!q) {
    const p = await api("prod"), a = p.rows.filter(r => r.st !== "wait").slice(-12).reverse();
    return h`${head("코일", "")}<section class="card">${findBox()}${recent.length ? h`<p class="sec">최근에 본 코일</p><div class="pick">${recent.map(c => h`<a class="btn" href="${coilURL(c)}">${c}</a>`)}</div>` : ""}</section>
    <section class="card"><div class="h"><h2>${md(p.day)}에 작업한 코일</h2></div>${a.length ? h`<ul class="res">${a.map(r => h`<li><a href="${coilURL(r.coil)}"><b>${r.coil}</b><span class="sub">${LN[r.line]}</span><span class="sm sub">${r.cu} · ${r.spec}</span><span class="sm sub">${r.b ? hm(r.b) : "작업 중"}</span></a></li>`)}</ul>` : none("아직 없습니다.")}</section>`;
  }
  let d;
  try { d = await api("coil?c=" + encodeURIComponent(q)); } catch (e) {
    if (![404, 400].includes(e.status)) throw e;
    let r = { rows: [] };
    if (e.status === 404) r = await api("find?q=" + encodeURIComponent(q));
    return h`${head("코일", `'${q}'${r.rows.length ? `이(가) 들어간 번호 ${r.rows.length}개` : ""}`)}<section class="card">${findBox(q)}${r.rows.length ? h`<ul class="res" style="margin-top:14px">${r.rows.map(x => h`<li><a href="${coilURL(x.coil)}"><b>${x.coil}</b><span class="pill">${x.st}</span><span class="sm sub">${x.cu} · ${x.spec || "규격 없음"}</span><span class="sm sub">${md(x.d)}</span></a></li>`)}</ul>` : none(e.status === 400 ? e.message : "이 번호의 기록을 찾지 못했습니다. 번호 일부만 넣어 보세요.")}</section>`;
  }
  recent = [d.coil, ...recent.filter(c => c !== d.coil)].slice(0, 8); try { localStorage.setItem("one.recent", JSON.stringify(recent)); } catch { /* 저장이 막힌 브라우저 */ }
  const s = d.stage, one = (n, v, m) => h`<div class="${v === "ok" ? "ok" : v === "warn" ? "warn" : v === "none" ? "none" : ""}">${n}<b>${m[v] || m.x}</b></div>`;
  const link = e => e.k === "plc" ? h`<a class="sm" href="slitter2-line?date=${e.day}">그날 속도 그래프</a>` : e.flat ? h`<a class="sm" href="flat-now">판 입체 보기</a>` : "";
  return h`${head(d.coil, [d.cu, d.spec, d.kg && ton(d.kg) + "톤"].filter(Boolean).join(" · "), findBox(""))}
  ${d.many ? h`<div class="bar">같은 번호가 다른 고객이나 규격에도 쓰였습니다. 다른 코일의 기록이 섞여 있을 수 있습니다.</div>` : ""}
  <p class="say">${s.out === "ok" ? "다 나갔습니다" : s.job === "ok" ? (d.erp ? "작업은 끝났고 아직 공장에 있습니다" : "작업이 끝났습니다") : s.job === "wait" ? "작업을 기다리고 있습니다" : "작업 기록이 없습니다"}</p>
  <section class="card"><div class="stages" style="margin:0">${d.erp ? one("들어옴", s.in, { ok: "기록 있음", none: "기록 없음", x: "아직" }) : ""}${one("작업", s.job, { ok: "끝남", wait: "남음", x: "기록 없음" })}${one("검사", s.check, { ok: "의심 없음", warn: "의심 있음", none: "기록 없음", x: "아직" })}${d.erp ? one("나감", s.out, { ok: "나감", wait: "공장에 있음", none: "기록 없음", x: "아직" }) : ""}</div></section>
  <div class="grid side"><section class="card">${d.events.map(e => h`<div class="ev ${e.none ? "none" : e.warn ? "warn" : ""}"><div class="t"><b>${e.k === "stock" ? "지금" : mdy(e.t)}</b>${e.k !== "stock" ? hm(e.t) : ""}</div><div class="l"></div><div class="c"><h3>${e.title}${e.min ? h` <span class="pill">${e.min}분 걸림</span>` : ""}</h3><p class="sub">${e.sub} ${link(e)}</p></div></div>`)}
  ${d.miss.length ? h`<p class="warnline" style="margin-top:16px">찾지 못한 기록: ${d.miss.join(", ")}</p>` : ""}${d.erp ? "" : h`<p class="sub sm" style="margin-top:12px">로그인하면 들어온 날, 재고, 나간 날도 보입니다.</p>`}</section>${memoBox(d.memos, "coil", d.coil)}</div>`;
};
const askCoil = e => { const q = e.target.q.value.trim().toUpperCase(); if (q) location.hash = coilURL(q).slice(1); };

let CS = null, cf = "care", cq = "", so = ["d30", -1];
VIEW.cust = async n => {
  if (n && !["ship", "idle", "drop"].includes(n)) return custOne(n);
  if (n) cf = "care";
  CS = await api("custs");
  return h`${head("고객", "", h`<button class="btn" data-a="cf" data-v="care" aria-pressed="${cf === "care"}">연락할 곳</button><button class="btn" data-a="cf" data-v="all" aria-pressed="${cf === "all"}">모두</button><input id="cq" value="${cq}" placeholder="고객 이름" aria-label="고객 이름">`)}<section class="card" id="ct">${custTable()}</section>`;
};
function custTable() {
  if (cf === "care") {
    const W = { ship: r => [r.old, "개", "석 달 넘게 못 나감"], idle: r => [ton(r.kg), "톤", "맡겨만 두고 일 없음"], drop: r => [r.d30, "건", `한 달 일이 평소 ${Math.round(r.avg)}건에서 줄어듦`] };
    const a = CS.rows.filter(r => r.why && r.n.includes(cq)).sort((x, y) => y.old - x.old || y.kg - x.kg), row = r => { const [n, u, t] = W[r.why[0]](r); return h`<a class="crow" href="${custURL(r.n)}"><span><b>${r.n}</b><span class="sub">${t}${r.memo ? ` · ${r.memo.body.slice(0, 24)}` : ""}</span></span><b class="big">${n}<small>${u}</small></b></a>`; };
    return h`<div class="two"><div><span>연락할 고객</span><b class="huge">${a.length}<small>곳</small></b></div><div class="rt"><span>석 달 넘게 못 나간 코일</span><b class="huge dim">${a.reduce((s, r) => s + r.old, 0)}<small>개</small></b></div></div>${a.slice(0, 6).map(row)}${a.length > 6 ? h`<details class="wk"><summary>${a.length - 6}곳 더</summary>${a.slice(6).map(row)}</details>` : ""}`;
  }
  const hd = [["n", "고객", 1], ["stock", "창고", -1], ["uns", "못 나감", -1], ["d30", "한 달 일", -1], ["last", "마지막 지시", -1]];
  if (me.money) hd.push(["sum", "12달 가공비", -1]);
  const a = CS.rows.map(r => ({ ...r, sum: r.amt && r.amt.slice(0, -1).reduce((x, y) => x + y, 0) })).filter(r => (cf === "all" || r.why) && r.n.includes(cq));
  a.sort((x, y) => (x[so[0]] < y[so[0]] || x[so[0]] == null ? -1 : x[so[0]] > y[so[0]] ? 1 : 0) * so[1]);
  return a.length ? h`<div class="tw"><table><thead><tr>${hd.map(([k, t, o]) => h`<th class="${k === "n" ? "" : "n"}${k === "last" ? " hide" : ""}" ${so[0] === k ? new Safe(`aria-sort="${so[1] < 0 ? "descending" : "ascending"}"`) : ""}><button data-a="so" data-k="${k}" data-o="${o}">${t}${so[0] === k ? (so[1] < 0 ? " ↓" : " ↑") : ""}</button></th>`)}<th class="hide">챙길 일</th></tr></thead><tbody>${a.map(r => h`<tr class="go" data-h="${custURL(r.n)}"><td><a class="co" href="${custURL(r.n)}">${r.n}</a>${r.memo ? h`<br><span class="sub sm">${r.memo.body.slice(0, 40)}</span>` : ""}</td>
  <td class="n">${r.stock ? h`${r.stock}코일<br><span class="sub sm">${ton(r.kg)}톤</span>` : "-"}</td><td class="n">${r.uns || "-"}${r.old ? h`<br><span class="sub sm">석 달 넘음 ${r.old}</span>` : ""}</td><td class="n">${r.d30}건<br><span class="sub sm">평소 ${r.avg < 1 ? "1건 안 됨" : Math.round(r.avg) + "건"}</span></td><td class="n hide">${r.last ? md(r.last) : "넉 달 없음"}</td>${me.money ? h`<td class="n">${man(r.sum)}만 원</td>` : ""}<td class="hide">${r.why ? h`<span class="b">${r.why[2]}</span><br><span class="sub sm">${r.why[1]}</span>` : ""}</td></tr>`)}</tbody></table></div>` : none("맞는 고객이 없습니다.");
}
AFTER.cust = () => { const q = $("#cq"); if (q) q.oninput = () => { cq = q.value.trim(); $("#ct").innerHTML = custTable(); }; };
async function custOne(n) {
  const d = await api("cust?n=" + encodeURIComponent(n));
  const list = (a, dt, more) => a.length ? h`<div class="tw"><table><thead><tr><th>코일</th><th>규격</th><th class="n">무게</th><th class="n">${dt}</th></tr></thead><tbody>${a.slice(0, more).map(x => h`<tr><td><a class="co" href="${coilURL(x.coil)}">${x.coil}</a></td><td>${x.spec || ""}</td><td class="n">${ton(x.kg)}톤</td><td class="n">${mdy(x.d)}<br><span class="sm ${x.days > 90 ? "warnline" : "sub"}">${x.days}일째</span></td></tr>`)}</tbody></table></div>` : none("없습니다.");
  const card = (t, a, dt, sub) => h`<section class="card"><div class="h"><h2>${t} ${a.length}개</h2><span>${ton(a.reduce((s, x) => s + x.kg, 0))}톤, 오래된 것부터</span></div>${list(a, dt, 8)}${a.length > 8 ? h`<details><summary>${a.length - 8}개 더 보기</summary>${list(a.slice(8), dt, 500)}</details>` : ""}</section>`;
  const rows = d.weeks.map(([k, v], i) => ({ v: { a: v }, label: every(d.weeks.length, 5)(i) ? md(k) : "", tip: `${md(k)}부터 한 주\n끝난 일 ${v}건` }));
  return h`${head(d.n, `마지막 지시 ${d.last ? md(d.last) : "넉 달 넘게 없음"} · 최근 한 달 ${d.d30}건, 평소 ${Math.round(d.avg)}건`, h`<a class="btn" href="#cust">고객 모두 보기</a>`)}
  ${d.why ? h`<div class="bar">${d.why[1]}. ${d.why[2]}.</div>` : ""}
  <div class="grid side"><div><section class="card"><div class="h"><h2>한 주마다 끝난 일</h2><span>최근 반년</span></div>${bars(rows, [["a", "끝난 일", "c-acc"]], "건", 120)}</section>
  ${d.open.length ? h`<section class="card"><div class="h"><h2>남은 일 ${d.open.length}건</h2></div><div class="tw"><table><tbody>${d.open.map(x => h`<tr><td>${x.coil ? h`<a class="co" href="${coilURL(x.coil)}">${x.coil}</a>` : "코일 번호 아직 없음"}</td><td>${x.spec || ""}</td><td>${x.line}</td><td class="n">${md(x.since)}부터</td></tr>`)}</tbody></table></div></section>` : ""}
  ${card("다 됐는데 못 나간 코일", d.uns, "끝난 날")}${card("창고에 있는 코일", d.stock, "들어온 날")}</div>${memoBox(d.memos, "cust", d.n)}</div>`;
}

VIEW.quality = async () => {
  const d = await api("quality"), K = [["y", "검사 기록 있음", "c-s1"], ["n", "기록 없음", "c-off"]];
  const mk = (a, w) => a.map((r, i) => ({ v: { y: r[2], n: r[1] - r[2] }, label: every(a.length, 6)(i) ? md(r[0]) : "", tip: `${long(r[0])}\n${w} ${r[1]}코일\n검사 기록 있음 ${r[2]}코일` }));
  const off = d.s2.filter(r => r[3] === "off"), n = off.reduce((s, r) => s + r[1], 0), S2 = mk(d.s2, "자른 것"), LVR = mk(d.lv, "작업한 것");
  const lost = d.lv.reduce((s, r) => s + r[1] - r[2], 0);
  const last = (a, i, w) => { const r = a.at(-1), full = r && r[2] >= r[1]; return h`<div class="two"><div><span>${r ? `${md(r[0])} ${w}` : "기록 없음"}</span><b class="huge">${r ? r[2] : 0}<small>/ ${r ? r[1] : 0} 코일 검사됨</small></b></div>${r ? h`<div class="rt"><span class="pill ${r[2] ? (full ? "ok" : "warn") : "bad"}">${r[2] ? (full ? "검사 잘 됨" : "일부 빠짐") : "검사 안 됨"}</span></div>` : ""}</div>`; };
  const cs = [...d.coils].sort((a, b) => b.n - a.n), crow = c => h`<a class="crow" href="${coilURL(c.coil)}"><span><b>${c.coil}</b><span class="sub">${c.cu || ""} · ${md(c.a)}</span></span><b class="big">${c.n}<small>곳</small></b></a>`;
  return h`${head("품질")}
  <div class="grid g2"><section class="card"><div class="h"><h2>슬리터 2 AI 검사</h2>${d.miss && d.s2.length && Date.parse(d.s2[0][0]) - Date.parse(d.from) > 7 * 864e5 ? h`<span>지난 기록을 모으는 중</span>` : ""}</div>${last(d.s2, 0, "작업")}${off.length ? h`<p class="warnline" style="margin-top:8px">${md(d.s2[0][0])}부터 ${off.length}일, ${n}코일은 검사를 안 했습니다</p>` : ""}<details class="wk"><summary>날마다 보기</summary>${legend(K)}${bars(S2, K, "코일", 150)}${table(["날짜", "자른 코일", "검사됨"], [...d.s2].reverse().map(r => [`${md(r[0])} ${wd(r[0])}`, r[1], r[2]]))}</details></section>
  <section class="card"><div class="h"><h2>레벨링 검사</h2></div>${last(d.lv, 0, "작업")}${lost ? h`<p class="warnline" style="margin-top:8px">${md(d.lv[0][0])}부터 ${lost}코일은 검사를 안 켰습니다</p>` : ""}<details class="wk"><summary>날마다 보기</summary>${legend(K)}${bars(LVR, K, "코일", 150)}${table(["날짜", "작업한 코일", "검사됨", "의심 장면"], [...d.lv].reverse().map(r => [`${md(r[0])} ${wd(r[0])}`, r[1], r[2], r[3]]))}</details></section></div>
  <section class="card"><div class="h"><h2>AI가 의심한 코일</h2><span>두 주 동안, 불량으로 정해진 것은 아닙니다</span></div>${d.coils.length ? h`${cs.slice(0, 5).map(crow)}${d.coils.length > 5 ? h`<details class="wk"><summary>${d.coils.length - 5}코일 더</summary>${cs.slice(5).map(crow)}</details>` : ""}` : none("두 주 동안 의심 기록이 없습니다.")}</section>
  <details class="card wk0"><summary>자세히 보는 화면</summary>${links(["slitter2-line", "leveling-line", "flat-now", "flat-alarm-log"])}</details>`;
};
const SCREENS = { "factory-lines": ["세 라인 한눈에", "공장 전체 흐름"], "slitter1-line": ["슬리터 1 라인", "순서, 난이도, 걸린 시간"], "slitter2-line": ["슬리터 2 라인", "속도, AI 의심, 작업 흐름"], "leveling-line": ["레벨링 라인", "절단, 평탄도, 텐션"],
  "flat-now": ["판 입체", "지금 판의 휨"], "flat-alarm-log": ["평탄도 알림 기록", "언제 알렸는지"], "ai-helper": ["레벨러 AI 헬퍼", "현장 운영자용"],
  "https://ohsung-system.vercel.app/": ["직원 ERP", "그린ERP를 잇는 기존 화면"], "https://ohsung-system.vercel.app/ohsung-hub.html": ["서비스 지도", "만든 서비스 모두"] };
const links = a => h`<div class="links">${a.map(k => h`<a href="${k}" ${k.startsWith("http") ? new Safe('target="_blank" rel="noopener"') : ""}>${SCREENS[k][0]}<small>${SCREENS[k][1]}</small></a>`)}</div>`;

let P = null;
const CAN = { "": "아직", help: "도움", main: "혼자 맡음" }, KIND = { day: "하루", am: "오전", pm: "오후" };
VIEW.people = async date => {
  const d = P = await api("people" + (date ? "?date=" + encodeURIComponent(date) : ""));
  const nm = id => d.people.find(p => p.id === id)?.name || "명단에서 빠진 사람", dis = d.edit ? "" : new Safe("disabled");
  const away = d.leave.filter(l => l.a <= d.day && d.day <= l.b);
  if (!d.people.length) return h`${head("사람", "누가 어느 라인을 맡는지, 누가 혼자 할 수 있는지 봅니다")}<section class="card"><h2>먼저 명단을 넣어 주세요</h2><p class="sub" style="margin:8px 0 14px">지금까지 누가 작업했는지 남은 기록이 한 건도 없습니다. 명단을 넣으면 날마다 배치를 누르기만 해도 기록이 쌓입니다.</p>${d.edit ? h`<button class="btn p" data-a="padd">명단 넣기</button>` : ""}</section>`;
  return h`${head("사람", `${long(d.day)}${d.day === d.today ? ", 오늘" : ""}`, h`<a class="btn" href="#people/${move(d.day, -1)}" aria-label="하루 앞">◀</a><a class="btn" href="#people/${move(d.day, 1)}" aria-label="하루 뒤">▶</a><a class="btn" href="#people">오늘</a>`)}
  <section class="card"><div class="h"><h2>배치</h2><span>${d.edit ? "이름을 누르면 바로 적힙니다" : ""}</span>${d.edit ? h`<div class="r"><button class="btn" data-a="same">앞서 적은 날과 똑같이</button></div>` : ""}</div>
  <div class="grid g3 lines3">${LK.map(k => { const on = d.place[k] || []; const a = d.people.filter(p => p.can[k] || on.includes(p.id)); const m = on.some(i => d.people.find(p => p.id === i)?.can[k] === "main");
    return h`<div><h3 class="b"><span class="dot c-${k}"></span>${LN[k]}</h3><p class="sm ${on.length && !m ? "warnline" : "sub"}">${!on.length ? "아직 안 적음" : m ? `${on.length}명` : "혼자 맡을 수 있는 사람이 없습니다"}</p><div class="pick">${(a.length ? a : d.people).map(p => h`<button class="btn" data-a="place" data-line="${k}" data-id="${p.id}" aria-pressed="${on.includes(p.id)}" ${dis}>${p.name}${away.some(l => l.person === p.id) ? " (쉼)" : ""}</button>`)}</div></div>`; })}</div></section>
  <section class="card"><div class="h"><h2>누가 무엇을 할 수 있나</h2><span>${d.edit ? "누를 때마다 아직, 도움, 혼자 맡음 순서로 바뀝니다" : ""}</span>${d.edit ? h`<div class="r"><button class="btn" data-a="padd">사람 더 넣기</button></div>` : ""}</div>
  <div class="tw"><table><thead><tr><th>이름</th>${LK.map(k => h`<th>${LN[k]}</th>`)}<th></th></tr></thead><tbody>${d.people.map(p => h`<tr><td><b>${p.name}</b>${p.job ? h`<br><span class="sub sm">${p.job}</span>` : ""}</td>${LK.map(k => h`<td><button class="btn" data-a="can" data-id="${p.id}" data-line="${k}" data-v="${p.can[k] || ""}" aria-pressed="${p.can[k] === "main"}" ${dis}>${CAN[p.can[k] || ""]}</button></td>`)}<td class="n">${d.edit ? h`<button class="lnk" data-a="leave" data-id="${p.id}">쉬는 날</button> <button class="lnk" data-a="pend" data-id="${p.id}">빼기</button>` : ""}</td></tr>`)}
  <tr><td class="sub">혼자 맡을 수 있는 사람</td>${LK.map(k => { const n = d.people.filter(p => p.can[k] === "main").length; return h`<td><span class="pill ${n < 2 ? "bad" : "ok"}">${n}명${n < 2 ? ", 모자람" : ""}</span></td>`; })}<td></td></tr></tbody></table></div></section>
  <section class="card"><div class="h"><h2>쉬는 날</h2></div>${d.leave.length ? h`<ul>${d.leave.map(l => h`<li class="memo row"><b>${nm(l.person)}</b><span>${md(l.a)}${l.b !== l.a ? `부터 ${md(l.b)}까지` : ""} ${KIND[l.kind]}</span>${d.edit ? h`<button class="lnk" data-a="unleave" data-id="${l.id}">취소</button>` : ""}</li>`)}</ul>` : none("적어 둔 쉬는 날이 없습니다.")}</section>`;
};

let MO = null, mi = 0;
const add = a => a.reduce((s, x) => s + x[1], 0), lab = m => +m.slice(5) + "월";
/* 한 달 셈: 매출 − 매입 − 비용. 고정비가 안 적힌 달은 어림(적힌 달 평균)으로만 보여 준다 */
function sums(r) {
  const work = r.s1 + r.s2 + r.lv, sale = work + (r.scrap || 0), buy = r.buy ? add(r.buy) : null, etc = r.etc ? add(r.etc) : null, now = r.m === MO.cur, guess = r.fix == null;
  const cost = now || (guess && MO.est == null) ? null : (guess ? MO.est : r.fix) + (etc || 0);
  return { work, sale, buy, etc, cost, guess, now, left: cost == null ? null : sale - (buy || 0) - cost };
}
function monthOne() {
  const r = MO.months[mi], x = sums(r), M = (v, u = "만 원") => v == null ? h`<b class="big nil">자료 없음</b>` : h`<b class="big">${man(v)}<small>${u}</small></b>`, G = h`<span class="pill warn">어림</span>`;
  const li = (n, v, sub) => h`<li><span>${n}${sub ? h` <span class="sub sm">${sub}</span>` : ""}</span><b>${v == null ? h`<span class="sub">자료 없음</span>` : man(v)}</b></li>`;
  return h`<div class="h"><h2>${r.m.slice(0, 4)}년 ${lab(r.m)}</h2><span>${x.now ? `${r.days}일째 진행 중` : ""}</span><div class="r"><button class="btn" data-a="mon" data-i="${mi - 1}" ${mi ? "" : new Safe("disabled")} aria-label="앞 달">◀</button><button class="btn" data-a="mon" data-i="${mi + 1}" ${mi < MO.months.length - 1 ? "" : new Safe("disabled")} aria-label="뒷달">▶</button></div></div>
  <div class="net ${x.left < 0 ? "neg" : ""}"><span>${x.now ? "지금까지 매출" : h`남는 돈 ${x.guess || r.buy == null ? G : ""}`}</span><b class="huge">${x.now ? man(x.sale) : x.left == null ? "자료 없음" : man(x.left)}${x.now || x.left != null ? h`<small>만 원</small>` : ""}</b>${x.now ? h`<span>남는 돈은 달이 끝난 뒤 셉니다</span>` : h`<span class="nt">${x.cost == null ? "비용 자료가 없어 셀 수 없습니다" : `비용은 ${MO.estFrom.map(lab).join("·")} 통장 평균${x.guess ? "으로 어림한 것" : ""}입니다. ${r.buy ? "" : "매입은 자료가 없어 빠졌습니다."}`}</span>`}</div>
  <div class="tri"><div><span><span class="dot c-s1"></span>매출</span>${M(x.sale)}</div><div><span><span class="dot c-buy"></span>매입</span>${M(x.buy)}</div><div><span><span class="dot c-s2"></span>비용</span>${M(x.cost)}${x.guess && x.cost != null ? G : ""}</div></div>
  <details class="wk"><summary>무엇이 들어 있나 (만 원)</summary><div class="grid g3 brk"><div><h3>매출</h3><ul>${LK.map(k => li("가공비, " + LN[k], r[k]))}${li("고철 판매", r.scrap, r.scrap != null ? "세금 뺀 금액" : "")}</ul></div>
  <div><h3>매입</h3><ul>${r.buy ? r.buy.map(i => li(i[0], i[1], i[2])) : h`<li class="sub">외주 가공비와 자재값이 적힌 결재가 없습니다</li>`}${li("원자재", null)}</ul><p class="sub sm">창고에 들어온 코일은 고객이 맡긴 것이라 매입으로 세지 않습니다.</p></div>
  <div><h3>비용</h3><ul>${r.items.length ? r.items.map(i => li(i[0], i[1])) : li("고정비", x.now ? null : MO.est, MO.est && !x.now ? `${MO.estFrom.map(lab).join(", ")} 평균으로 어림` : "")}${r.etc ? r.etc.map(i => li(i[0], i[1], i[2])) : li("식대, 기름값 등", null)}${r.wait ? r.wait.map(i => li(i[0], i[1], "결재 전이라 안 셈")) : ""}</ul></div></div></details>`;
}
VIEW.money = async () => {
  const d = MO = await api("money"); if (!d.months.length) return h`${head("돈")}${none("실적이 없습니다.")}`;
  mi = Math.max(0, d.months.findLastIndex(r => r.m !== d.cur));
  const all = d.months.map(sums), max = Math.max(...all.map(x => Math.max(x.sale, (x.buy || 0) + (x.cost || 0)))), H = v => (v / max * 100).toFixed(1) + "%", hole = all.some(x => x.guess && !x.now);
  const top = d.cust[0];
  return h`${head("돈")}
  <section class="card" id="mm">${monthOne()}</section>
  <section class="card"><div class="h"><h2>달마다 매출과 나간 돈</h2></div><div class="lg"><span><span class="dot c-s1"></span>매출</span><span><span class="dot c-s2"></span>나간 돈(매입+비용)</span>${hole ? h`<span><span class="dot c-est"></span>어림</span>` : ""}</div>
  <div class="pairs">${d.months.map((r, i) => { const x = all[i], out = x.cost == null ? null : x.cost + (x.buy || 0); return h`<button class="pair" data-a="mon" data-i="${i}" aria-pressed="${i === mi}" data-tip="${`${r.m.slice(0, 4)}년 ${lab(r.m)}${x.now ? " (진행 중)" : ""}\n매출 ${man(x.sale)}만 원\n나간 돈 ${out == null ? "자료 없음" : `${man(out)}만 원${x.guess ? " (어림)" : ""}`}${x.left == null ? "" : `\n남는 돈 ${man(x.left)}만 원`}`}"><span class="bx"><i class="c-s1" style="height:${H(x.sale)}"></i>${out == null ? "" : h`<i class="${x.guess ? "c-est" : "c-s2"}" style="height:${H(out)}"></i>`}</span><span>${+r.m.slice(5)}<em>월</em></span></button>`; })}</div>
  ${table(["달", "매출", "매입", "비용", "남는 돈"], d.months.map((r, i) => { const x = all[i], g = x.guess ? " 어림" : ""; return [`${r.m.slice(2, 4)}년 ${lab(r.m)}`, man(x.sale), x.buy == null ? "자료 없음" : man(x.buy), x.cost == null ? "자료 없음" : man(x.cost) + g, x.left == null ? "-" : man(x.left) + (g || (x.buy == null ? " 어림" : ""))]; }).reverse())}</section>
  <div class="grid g2"><section class="card"><div class="h"><h2>비어 있는 자료</h2></div><ul class="need"><li><b>비용</b> 8월부터 적힌 것이 없습니다<span>하나은행 계좌 두 개의 거래내역 엑셀</span></li><li><b>카드</b> 어디에 썼는지 모릅니다<span>현대카드, 하나카드 이용내역 엑셀</span></li><li><b>매입</b> 7월 결재 한 번뿐입니다<span>홈택스 매입 세금계산서 목록 엑셀</span></li><li><b>고철</b> 7월만 적혀 있습니다<span>고철 판매 계산서나 입금 내역</span></li></ul><p class="sub sm" style="margin-top:10px">대출 원금과 설비값은 비용에 넣지 않았습니다.</p></section>
  <section class="card"><div class="h"><h2>${top && !hide.on ? `${top[0]}가 매출의 ${Math.round(top[1] / d.total * 100)}%` : "고객별 매출"}</h2><span>최근 ${d.nmon}달 가공비, 만 원</span></div><div class="hb">${[...d.cust, [`나머지 ${d.rest[0]}곳`, d.rest[1]]].map(([n, v]) => h`<span>${n}</span><i style="width:${(v / d.cust[0][1] * 100).toFixed(1)}%"></i><span class="n">${man(v)}</span>`)}</div></section></div>`;
};

VIEW.link = async () => {
  const d = await api("link"), S = { ok: ["들어옴", "ok"], rest: ["쉬는 중", ""], bad: ["확인 필요", "bad"] };
  const bad = d.rows.filter(r => r.st === "bad");
  return h`${head("연결")}
  <section class="card"><div class="two"><div><span>${bad.length ? "확인할 곳" : "자료가 모두 잘 들어옵니다"}</span><b class="huge">${bad.length || d.rows.length}<small>곳</small></b></div></div>${[...d.rows].sort((a, b) => (b.st === "bad") - (a.st === "bad")).map(r => h`<details class="job"><summary><b>${r.n}</b><span class="rt"><span class="pill ${S[r.st][1]}">${S[r.st][0]}</span></span></summary><div class="in"><p>${r.what}</p><p>마지막으로 받은 때: ${r.at ? `${md(r.at)} ${hm(r.at)}` : "기록 없음"}</p>${r.note ? h`<p class="b">${r.note}</p>` : ""}${r.call ? h`<p>멈추면: ${r.call}</p>` : ""}</div></details>`)}</section>
  <details class="card wk0"><summary>쓰던 화면 모두</summary>${links(Object.keys(SCREENS))}</details>
  <details class="card wk0"><summary>아직 자료가 없는 것 ${d.gap.length}가지</summary>${d.gap.map(([a, b]) => h`<div class="memo"><b>${a}</b><p class="sub">${b}</p></div>`)}</details>
  ${me.admin ? h`<p style="margin-top:16px"><a class="btn" href="#roles">누가 무엇을 보나 정하기</a></p>` : ""}`;
};

VIEW.roles = async () => {
  const d = await api("roles");
  return h`${head("누가 무엇을 보나", "바꾸면 그 사람이 다음에 열 때부터 적용됩니다", h`<a class="btn" href="#link">뒤로</a>`)}<section class="card"><div class="tw"><table><thead><tr><th>이름</th><th>역할</th><th>돈 화면</th></tr></thead><tbody>${d.rows.map(r => { const on = r.money == null ? d.moneyRoles.includes(r.role) : !!r.money; return h`<tr data-id="${r.id}" data-money="${on ? 1 : 0}"><td><b>${r.name}</b></td><td><select data-a="role" aria-label="${r.name} 역할">${Object.entries(d.roles).map(([k, n]) => h`<option value="${k}" ${k === r.role ? new Safe("selected") : ""}>${n}</option>`)}</select></td><td><button class="btn" data-a="rmoney" aria-pressed="${on}">${on ? "보임" : "안 보임"}</button></td></tr>`; })}</tbody></table></div></section>
  <section class="card"><h2>최근에 누른 기록</h2><ul class="sm" style="margin-top:10px">${d.log.map(l => h`<li class="sub">${md(l.at)} ${hm(l.at)} ${l.by}: ${ACT[l.act] || l.act}</li>`)}</ul></section>`;
};
const ACT = { "task-done": "할 일 확인함", "task-later": "할 일 미룸", "task-who": "할 일 맡김", "task-note": "할 일 메모", "task-new": "할 일 적음", "task-undo": "할 일 되돌림", "person-add": "사람 넣음", "person-can": "맡을 라인 바꿈", "person-end": "사람 뺌", place: "배치 적음", leave: "쉬는 날 적음", "leave-undo": "쉬는 날 취소", memo: "메모 남김", "memo-end": "메모 지움", role: "역할 바꿈" };

// ── 큰 화면(TV): 코일 그림 하나가 일 하나. 왼쪽 = 기다리는 일, 오른쪽 = 끝난 일. #tv = 공장, #tv/코일번호 = 그 코일이 지나온 길
const TC = { s1: "#6fb1ff", s2: "#ff9a5c", lv: "#3fe0b5" };
const roll = (x, y, r, c, on) => h`<g transform="translate(${x} ${y})"><circle r="${r}" fill="#cfd3ea"/>${[.86, .73, .6].map(k => h`<circle r="${(r * k).toFixed(1)}" fill="none" stroke="#8b91bb" stroke-width="${Math.max(1, r / 34).toFixed(1)}"/>`)}<circle r="${(r * .46).toFixed(1)}" fill="${c}"/>${on != null ? h`<g class="${on ? "spin" : ""}">${[0, 120, 240].map(a => h`<path d="M0 0V${-(r * .4).toFixed(1)}" stroke="#14145f" stroke-width="${(r / 9).toFixed(1)}" stroke-linecap="round" transform="rotate(${a})"/>`)}</g>` : ""}</g>`;
const tx = (x, y, s, t, o = "") => h`<text x="${x}" y="${y}" font-size="${s}" ${new Safe(o)}>${t}</text>`;
const stage = (title, right, body) => h`<a class="out" href="#today" aria-label="큰 화면 닫기">닫기</a><svg class="stage" viewBox="0 0 1920 1080" role="img" aria-label="${title}">${tx(70, 104, 54, title, 'class="w"')}${tx(1850, 104, 40, right, 'text-anchor="end" class="d"')}${body}</svg>`;
function lane(l, y, off, live) {
  const c = TC[l.k], st = lineState(l, off), on = st === "run", w = live ? l.run + l.wait : 0, wait = Math.max(0, w - (l.run ? 1 : 0));
  // 몇 개 안 되면 크게 한 줄, 많으면 작게 세 줄로 쌓는다(코일 수 = 실제 일 수)
  const row = (n, x0, x1, dir) => { const big = n * 60 <= x1 - x0, R = big ? 30 : 19, per = big ? n : Math.max(8, Math.ceil(n / 3)), g = big ? 60 : Math.min(41, (x1 - x0 - 38) / (per - 1)); return Array.from({ length: Math.min(n, 90) }, (_, i) => { const c1 = Math.floor(i / per), x = R + (i % per) * g; return roll(dir < 0 ? x1 - x : x0 + x, y + 114 - R - c1 * 39, R, dir < 0 ? "#2a2a86" : c); }); };
  const col = st === "run" ? "#7df0b0" : st === "stop" ? "#ffd900" : "#aeb3dc";
  return h`<g><rect x="640" y="${y - 78}" width="1210" height="216" rx="22" fill="#20207f"/>
  ${tx(672, y - 22, 44, l.n, 'class="w"')}<circle cx="${l.k === "lv" ? 838 : 870}" cy="${y - 37}" r="11" fill="${col}" class="${on ? "blink" : ""}"/>${tx(l.k === "lv" ? 862 : 894, y - 24, 36, STATE[st][0], `fill="${col}" font-weight="700"`)}
  <path d="M672 ${y + 116}H1610" stroke="#5257b5" stroke-width="5" stroke-linecap="round"/>
  ${row(wait, 672, 1010, -1)}
  ${roll(1098, y + 56, 58, c, on)}<path d="M1098 ${y - 2}H1310" stroke="#cfd3ea" stroke-width="9"/><path class="${on ? "run" : ""}" d="M1098 ${y - 2}H1310" stroke="#8b91bb" stroke-width="9" stroke-dasharray="16 22"/>
  <rect x="1196" y="${y - 44}" width="58" height="158" rx="10" fill="${c}"/>${l.k === "lv" ? [0, 1, 2].map(i => h`<circle cx="1225" cy="${y - 20 + i * 36}" r="13" fill="#14145f"/>`) : [0, 1, 2, 3].map(i => h`<path d="M1210 ${y - 24 + i * 16}h30" stroke="#14145f" stroke-width="7" stroke-linecap="round"/>`)}
  ${row(l.done, 1310, 1610, 1)}
  ${tx(1822, y + 104, 150, l.done, `text-anchor="end" fill="#fff" font-weight="850"`)}${tx(1822, y - 28, 32, "끝난 일", 'text-anchor="end" class="d"')}</g>`;
}
VIEW.tv = async c => {
  if (c) return tvCoil(c);
  const d = await api("today"), L = d.lines, live = d.day === d.today && !d.off, sum = k => L.reduce((a, l) => a + l[k], 0), done = sum("done"), left = live ? sum("run") + sum("wait") : 0, p = done / Math.max(1, done + left), f = d.flow, R = 214, len = 2 * Math.PI * R, now = d.tasks.filter(t => t.lv !== "week").length;
  const foot = (x, t, v, u) => h`${tx(x, 938, 36, t, 'class="d"')}<text x="${x}" y="1020" class="w" font-size="78">${v}<tspan font-size="36" dx="8">${u}</tspan></text>`;
  return stage("오성철강 공장, 지금", `${long(live ? d.day : d.today)}${d.off ? `, ${d.off}` : ""}`, h`
  <g transform="translate(318 492)"><circle r="258" fill="#cfd3ea"/>${[246, 182, 170, 158, 146].map(r => h`<circle r="${r}" fill="none" stroke="#8b91bb" stroke-width="3"/>`)}<circle r="${R}" fill="none" stroke="#aeb3d8" stroke-width="50"/><circle r="${R}" fill="none" stroke="#ffd900" stroke-width="50" stroke-dasharray="${(p * len).toFixed(1)} ${len.toFixed(1)}" transform="rotate(-90)"/><circle r="152" fill="#14145f"/>
  ${tx(0, -72, 36, live ? "오늘 끝낸 일" : `${md(d.day)} 끝낸 일`, 'text-anchor="middle" class="w"')}${tx(0, 72, 168, done, 'text-anchor="middle" fill="#ffd900" font-weight="850"')}${left ? tx(0, 122, 38, `${left}건 남음`, 'text-anchor="middle" class="w"') : ""}</g>
  ${L.map((l, i) => lane(l, 228 + i * 234, d.off, live))}
  <path d="M70 876H1850" stroke="#3a3aa0" stroke-width="3"/>
  ${f ? h`${foot(70, "들어온 코일", f.in[0], "개")}${foot(500, "나간 제품", f.out[0], "건")}${foot(930, "창고에 있는 코일", f.stock[0], "개")}` : foot(70, "기다리는 일", left, "건")}${foot(1420, "지금 처리할 일", now, "건")}`);
};
async function tvCoil(c) {
  const d = await api("coil?c=" + encodeURIComponent(c)), E = k => d.events.find(e => e.k === k), i = E("in"), j = d.events.find(e => e.k === "job" && e.min) || E("job"), p = E("plc"), v = E("check"), o = E("out");
  const m = p && /([\d,]+) m/.exec(p.sub), n = v && /의심 ([\d,]+)/.exec(v.title), S4 = [
    ["들어옴", i && md(i.t), d.kg ? ton(d.kg) : "?", "톤", i ? "무게와 규격을 적습니다" : "기록 없음", "그린ERP"],
    ["자름", j && md(j.t), m ? m[1] : j?.min || "?", m ? "m" : "분", j?.min && m ? `${j.min}분 걸렸습니다` : "장비가 스스로 적습니다", "장비 신호"],
    ["AI 검사", v && md(v.t), n ? n[1] : v ? "0" : "?", "곳", n ? "사람이 다시 볼 곳입니다" : v ? "의심한 곳이 없습니다" : "기록 없음", "카메라"],
    ["나감", o && md(o.t), i && o ? Math.round((Date.parse(o.t.slice(0, 10)) - Date.parse(i.t.slice(0, 10))) / 864e5) : "?", "일", o ? "들어와서 나갈 때까지" : "아직 공장에 있습니다", "출고 기록"]];
  return stage("코일 하나가 지나온 길", `코일 ${d.coil}`, h`${tx(70, 214, 84, "번호 하나로 다 이어집니다", 'fill="#ffd900" font-weight="850"')}
  <path d="M290 440H1630" stroke="#5257b5" stroke-width="14"/><path class="run" d="M290 440H1630" stroke="#ffd900" stroke-width="6" stroke-dasharray="16 22"/>
  ${S4.map(([t, dt, a, u, s, w], k) => { const x = 290 + k * 447; return h`${roll(x, 440, 112, k === 2 ? "#ffd900" : "#2a2a86", k === 1 ? true : null)}${k === 2 ? h`<circle cx="${x}" cy="440" r="26" fill="none" stroke="#14145f" stroke-width="9"/><path d="M${x + 19} 459l20 20" stroke="#14145f" stroke-width="10" stroke-linecap="round"/>` : ""}
  ${tx(x, 296, 40, dt || "", 'text-anchor="middle" class="d"')}${tx(x, 628, 56, t, 'text-anchor="middle" class="w"')}<text x="${x}" y="772" text-anchor="middle" fill="#ffd900" font-weight="850" font-size="132">${a}<tspan font-size="54" dx="8">${u}</tspan></text>${tx(x, 842, 36, s, 'text-anchor="middle" class="w2"')}<rect x="${x - 120}" y="892" width="240" height="66" rx="33" fill="#2a2a86"/>${tx(x, 938, 36, w, 'text-anchor="middle" class="w"')}`; })}`);
}
addEventListener("keydown", e => { if (e.key === "Escape" && page === "tv" && !document.fullscreenElement) location.hash = "today"; });

// ── 알림·창
let tt = 0;
function say(t, undo) {
  toast.innerHTML = h`<span>${t}</span>${undo ? h`<button>되돌리기</button>` : ""}`; toast.hidden = false;
  if (undo) $("button", toast).onclick = () => { toast.hidden = true; act(undo); };
  clearTimeout(tt); tt = setTimeout(() => { toast.hidden = true; }, undo ? 9000 : 4000);
}
async function act(fn, ok, undo) { try { await fn(); if (ok) say(ok, undo); await go(true, true); return true; } catch (e) { say(e.message); return false; } }
function ask(title, body, yes, fn) {
  dlg.innerHTML = h`<form method="dialog"><h2>${title}</h2>${body}<p class="err" hidden></p><div class="foot"><button type="button" class="btn" data-x>닫기</button>${yes ? h`<button class="btn p" value="y">${yes}</button>` : ""}</div></form>`;
  $("[data-x]", dlg).onclick = () => dlg.close();
  $("form", dlg).onsubmit = async e => {
    e.preventDefault(); const b = $(".btn.p", dlg); if (!b || b.disabled) return; b.disabled = true;
    try { await fn(Object.fromEntries(new FormData(e.target))); dlg.close(); await go(true, true); } catch (x) { const p = $(".err", dlg); p.textContent = x.message; p.hidden = false; b.disabled = false; }
  };
  dlg.showModal();
}
const login = () => ask("직원 로그인", h`<p class="sub">직원 ERP에 쓰는 이메일과 비밀번호입니다.</p><label>이메일<input name="email" type="email" autocomplete="username" required></label><label>비밀번호<input name="password" type="password" autocomplete="current-password" required></label><label class="ck"><input type="checkbox" name="stay">이 컴퓨터에서 계속 로그인</label>`, "로그인", async f => {
  try { await auth("password", { email: f.email.trim(), password: f.password }, f.stay); } catch (e) { throw new Error(e.status ? "이메일이나 비밀번호가 맞지 않습니다." : "로그인 서버에 닿지 못했습니다."); }
  try { await boot(true); } catch (e) { if (ses) { keepSes(null); boot(); } throw e; }
});

document.addEventListener("submit", e => {
  if (e.target.id === "ff") { e.preventDefault(); askCoil(e); }
  if (e.target.id === "mf") { e.preventDefault(); const f = e.target, b = f.body.value.trim(); if (b) { document.activeElement.blur(); act(() => api("memo", { kind: f.dataset.kind, key: f.dataset.key, body: b }), "남겼습니다"); } }
});
document.addEventListener("change", e => { if (e.target.name === "how") $$("[data-w]", dlg).forEach(l => { l.hidden = l.dataset.w !== e.target.value; }); if (e.target.dataset.a === "role") { const r = e.target.closest("tr"); e.target.blur(); act(() => api("role", { id: r.dataset.id, role: e.target.value, money: null }), "역할을 바꿨습니다"); } });
document.addEventListener("click", e => {
  const b = e.target.closest("[data-a]");
  if (!b) { const r = e.target.closest("tr[data-h]"); if (r && !e.target.closest("a,button") && !String(getSelection())) location.hash = r.dataset.h.slice(1); return; }
  const a = b.dataset.a, x = b.dataset, k = b.closest("[data-k]")?.dataset.k, t = a !== "so" && T?.tasks.find(v => v.key === k), id = +x.id;
  const undo = () => api("undo", { key: k });
  const D = {
    login: () => { if (dlg.open) dlg.close(); login(); }, menu: () => { ask("더보기", h`<div class="sheet">${me.pages.filter(p => me.pages.length <= 5 ? false : !["today", "prod", "coil", "cust"].includes(p)).map(p => h`<a href="#${p}">${icon(p)}${NM[p]}</a>`)}</div><p class="sub" style="margin-top:14px">${me.login ? `${me.name}, ${me.roleName}` : "현장 화면"} ${meBtn()}</p><p class="act2">${toolBtn()}</p>`); $$(".sheet a,.act2 a", dlg).forEach(x => { x.onclick = () => dlg.close(); }); },
    hide: async () => { if (dlg.open) dlg.close(); try { await setHide(!hide.on); say(hide.on ? "고객 이름과 금액을 가렸습니다" : "가린 것을 풀었습니다"); go(); } catch { say("가릴 이름을 읽지 못해 켜지 않았습니다"); } },
    mon: () => { mi = +x.i; $("#mm").innerHTML = monthOne(); $$(".pair").forEach(q => q.setAttribute("aria-pressed", q.dataset.i === x.i)); }, again: () => go(), logout: async () => { if (dlg.open) dlg.close(); if (hide.on) await setHide(false); keepSes(null); T = CS = P = null; location.hash = "today"; boot(true); },
    done: () => ask(t.t, h`<p class="sub">${t.do}</p><label>한 일이나 까닭 (안 적어도 됩니다)<textarea name="note" rows="3" maxlength="300"></textarea></label>`, "확인함", async f => { await api("task", { a: "done", key: k, note: f.note }); say("목록에서 내렸습니다", undo); }),
    more: () => ask(t.t, h`<label>어떻게 할까요<select name="how"><option value="who">다른 사람에게 맡기기</option><option value="later">나중에 다시 보기</option><option value="note">메모만 남기기</option></select></label>
      <label data-w="who">맡길 사람<select name="who">${Object.entries(me.roles).map(([r, n]) => h`<option value="${r}" ${t.who === r ? new Safe("selected") : ""}>${n}</option>`)}</select></label><label data-w="later" hidden>언제 다시 볼까요<select name="n"><option value="1">내일</option><option value="3">사흘 뒤</option><option value="7">한 주 뒤</option><option value="30">한 달 뒤</option></select></label><label data-w="note" hidden>메모<textarea name="note" rows="3" maxlength="300">${t.note || ""}</textarea></label>`, "저장", async f => { await api("task", { a: f.how, key: k, who: f.who, n: f.n, note: f.note }); say(f.how === "later" ? "그날 다시 보여 드리겠습니다" : "저장했습니다", f.how === "later" ? undo : null); }),
    rows: () => ask(t.t, h`<div class="tw" style="max-height:55vh;overflow:auto;margin-top:10px"><table><tbody>${t.rows.map(r => h`<tr>${r.map((c, i) => h`<td>${i ? c : h`<b>${c}</b>`}</td>`)}</tr>`)}</tbody></table></div>`),
    new: () => ask("할 일 적기", h`<label>무엇을<input name="t" maxlength="80" required></label><label>설명 (안 적어도 됩니다)<input name="why" maxlength="200"></label><label>누가<select name="to">${Object.entries(me.roles).map(([r, n]) => h`<option value="${r}" ${r === "manager" ? new Safe("selected") : ""}>${n}</option>`)}</select></label><label>언제까지<select name="lv"><option value="today">오늘 안에</option><option value="now">지금</option><option value="week">이번 주</option></select></label>`, "적기", async f => { await api("task", { a: "new", ...f }); say("적었습니다"); }),
    cf: () => { cf = x.v; if (arg) history.replaceState(null, "", "#cust"), arg = ""; $("#ct").innerHTML = custTable(); $$("[data-a=cf]").forEach(q => q.setAttribute("aria-pressed", q.dataset.v === cf)); },
    so: () => { so = so[0] === x.k ? [x.k, -so[1]] : [x.k, +x.o]; $("#ct").innerHTML = custTable(); },
    "memo-end": () => act(() => api("memo", { a: "end", kind: x.kind, id }), "지웠습니다"),
    padd: () => ask("명단 넣기", h`<p class="sub">한 줄에 한 사람씩, 이름 뒤에 쉼표를 찍고 혼자 맡을 수 있는 라인을 적습니다.</p><textarea name="text" rows="7" required placeholder="홍길동, 슬리터 1&#10;김철수, 슬리터 2, 레벨링&#10;이영희, 사무실"></textarea>`, "넣기", async f => { await api("people", { a: "add", text: f.text }); say("넣었습니다"); }),
    can: () => act(() => api("people", { a: "can", id, line: x.line, v: { "": "help", help: "main", main: "" }[x.v] })),
    place: () => { const s = new Set(P.place[x.line] || []); s.has(id) ? s.delete(id) : s.add(id); act(() => api("people", { a: "place", day: P.day, line: x.line, people: [...s] })); },
    same: () => act(async () => {
      const last = P.days.map(v => v.day).filter(v => v < P.day).sort().pop(); if (!last) throw new Error("앞서 적은 배치가 없습니다");
      const o = await api("people?date=" + last), ids = new Set(P.people.map(p => p.id));
      for (const l of LK) if (o.place[l]) await api("people", { a: "place", day: P.day, line: l, people: o.place[l].filter(i => ids.has(i)) });
    }, "앞서 적은 날과 똑같이 적었습니다"),
    pend: () => ask(`${P.people.find(p => p.id === id).name} 님을 명단에서 뺄까요?`, h`<p class="sub">지난 배치 기록은 그대로 남습니다.</p>`, "빼기", async () => { await api("people", { a: "end", id }); say("명단에서 뺐습니다"); }),
    leave: () => ask(`${P.people.find(p => p.id === id).name} 님 쉬는 날`, h`<label>언제부터<input type="date" name="from" value="${P.day}" required></label><label>언제까지<input type="date" name="to" value="${P.day}" required></label><label>얼마나<select name="kind">${Object.entries(KIND).map(([q, n]) => h`<option value="${q}">${n}</option>`)}</select></label><p class="sub sm" style="margin-top:10px">쉬는 까닭은 적지 않습니다.</p>`, "적기", async f => { await api("people", { a: "leave", id, ...f }); say("적었습니다"); }),
    unleave: () => act(() => api("people", { a: "unleave", id }), "취소했습니다"),
    rmoney: () => { const r = b.closest("tr"); act(() => api("role", { id: r.dataset.id, role: $("select", r).value, money: r.dataset.money !== "1" }), "바꿨습니다"); },
  };
  D[a]?.();
});
const showTip = (c, x, y) => { tip.textContent = c.dataset.tip; tip.hidden = false; const r = tip.getBoundingClientRect(); tip.style.left = Math.max(6, Math.min(innerWidth - r.width - 6, x - r.width / 2)) + "px"; tip.style.top = Math.max(6, y - r.height - 14) + "px"; };
function hideTip() { tip.hidden = true; }
document.addEventListener("pointermove", e => { const c = e.target.closest?.("[data-tip]"); c ? showTip(c, e.clientX, e.clientY) : hideTip(); });
document.addEventListener("focusin", e => { const c = e.target.closest("[data-tip]"); if (c && c.matches(":focus-visible")) { const r = c.getBoundingClientRect(); showTip(c, r.left + r.width / 2, r.top); } });
document.addEventListener("focusout", hideTip);
document.addEventListener("scroll", hideTip, { passive: true });

async function boot(strict) {
  const had = ses;
  try {
    if (had && !me) { ses = null; try { me = await api("me"); } finally { ses = had; } }      // 출입증을 새로 받으려면 로그인 서버 주소부터 알아야 함
    me = await api("me");
  } catch (e) {
    if (strict && had) throw e;
    if (had && e.status === 401) { keepSes(null); return boot(); }
    main.innerHTML = h`<div class="card"><p class="b">${e.message}</p><p style="margin-top:12px"><button class="btn" id="re">다시 열기</button></p></div>`;
    $("#re").onclick = () => location.reload();
    return;
  }
  count = 0; main.innerHTML = "";
  let on = false; try { on = sessionStorage.getItem("one.hide") === "1"; } catch { /* 저장이 막힌 브라우저 */ }
  if (on) try { await setHide(true); } catch (e) { main.innerHTML = h`<div class="card"><p class="b">발표 모드에서 가릴 이름을 읽지 못했습니다. 이름이 보이지 않게 화면을 열지 않았습니다.</p><p style="margin-top:12px"><button class="btn" id="re">다시 열기</button></p></div>`; $("#re").onclick = () => location.reload(); return; }
  await go();
}
addEventListener("hashchange", () => { if (dlg.open) dlg.close(); if (me) go(); });
boot();
