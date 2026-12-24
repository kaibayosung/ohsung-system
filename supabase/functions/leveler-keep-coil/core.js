// 점심 때 장비를 껐다 켜면 빠지는 코일 번호를 이어 줄지 판단만 한다(읽기 전용, 아무것도 보내지 않음).
// index.ts(실제 동작)와 replay.mjs(지난 기록 시험)가 같은 코드를 쓴다.
const LOST_FROM = "11:30:00", LOST_TO = "13:40:00"; // 번호가 빠진 시각이 점심 무렵일 때만
export const TILL = "15:00:00"; // 이 시각까지 라인이 안 움직이면 포기하고 사람에게 맡긴다
const DAY = 86400000;
const okCoil = (c) => !!c && !/^0*$/.test(String(c).trim());
const q = (s) => "'" + String(s).replace(/[^\w\-.\/() 가-힣]/g, "") + "'";
const sec = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + s; };
const minus = (d, n) => new Date(Date.parse(d + "T00:00:00Z") - n * DAY).toISOString().slice(0, 10);

/** 지시 '4X3000=106, 4X3000=106, 4X3000=나머지(105)' → 317. 장수가 하나도 없으면 null */
export function planOf(rule) {
  let n = 0;
  for (const m of String(rule || "").matchAll(/\d+(?:\.\d+)?\s*[xX*]\s*\d+(?:\.\d+)?\s*=\s*[^\d,]{0,6}\(?(\d+)/g)) n += +m[1];
  return n || null;
}
/** 최근 30초 안에 철판이 실제로 앞으로 나갔는지. 멈춘 채 값만 0으로 돌아온 것은 움직임이 아니다 */
export function moved(rows) {
  if (!rows.length) return false;
  const end = sec(rows[rows.length - 1].t), v = rows.filter((r) => end - sec(r.t) <= 30).map((r) => +r.mv);
  return Math.max(...v) > 50 && Math.max(...v) - Math.min(...v) > 50;
}
export const tail = (sql, day, till) => sql(
  `SELECT ID id, DATE_FORMAT(TIMESTAMP,'%H:%i:%s') t, COIL_ID coil, MOVELENSV mv, CUTLENSET c FROM LEVELING_DATA
   WHERE TIMESTAMP BETWEEN '${day} 05:00:00' AND '${day} ${till || "23:59:59"}' ORDER BY ID DESC LIMIT 20`).then((r) => r.reverse());

/**
 * why: ok(번호 있음) none stale time newcoil done finished noplan length → 잇지 않음 / wait(라인이 움직이면 이음) / go(지금 이음)
 * prev 는 앞서 'wait' 로 판단한 결과. 같은 코일이 빠진 채 그대로면 다시 세지 않고 움직임만 본다(움직이면 몇 초 안에 잇기 위해).
 * till 은 지난 기록 시험에서만 쓴다.
 */
export async function decide(sql, day, now, prev, till) {
  const a = await tail(sql, day, till), last = a[a.length - 1];
  if (!last) return { why: "none" };
  if (sec(now) - sec(last.t) > 120) return { why: "stale" };
  if (okCoil(last.coil)) return { why: "ok" };
  const end = till || "23:59:59", between = `BETWEEN '${day} 05:00:00' AND '${day} ${end}'`;
  const [L] = await sql(`SELECT ID id, DATE_FORMAT(TIMESTAMP,'%H:%i:%s') t, COIL_ID coil, BOXIDX b, CUTLENSET c FROM LEVELING_DATA
    WHERE ID > ${+last.id - 20000} AND TIMESTAMP ${between} AND COIL_ID > '0000000000' ORDER BY ID DESC LIMIT 1`);
  if (!L) return { why: "none" };
  const o = { coil: L.coil, box: Math.max(1, +L.b || 1), lost: `${day} ${L.t}` };
  if (L.t < LOST_FROM || L.t > LOST_TO || now > TILL) return { why: "time", ...o };

  const verdict = () => Math.abs(+last.c - +L.c) > 10 ? "length" : moved(a) ? "go" : "wait";
  if (prev && prev.why === "wait" && prev.lost === o.lost) return { ...prev, why: verdict() };

  const [g] = await sql(`SELECT coil_id coil, close_reason w, DATE_FORMAT(ended_at,'%H:%i:%s') e FROM recording_segment
    WHERE kind='JOB' AND started_at ${between} ORDER BY started_at DESC LIMIT 1`);
  if (!g || g.coil !== L.coil) return { why: "newcoil", ...o };
  const closed = g.e && g.e <= end; // 사람이 박스를 끝낸 것이면 잇지 않는다
  if (closed && /BOX_JOB_END|BOX_SWITCH/.test(g.w || "")) return { why: "done", ...o };

  // 오늘 지시를 먼저. 상태가 '완료'여도 쓴다(번호가 빠질 때 저절로 '완료'로 바뀌므로)
  const [j] = await sql(`SELECT id, company_name cu, process_rule pr FROM erp_data WHERE work_type='LEVELLING' AND product_name=${q(L.coil)}
    AND work_date BETWEEN '${minus(day, 14)}' AND '${day}' ORDER BY work_date DESC, id DESC LIMIT 1`);
  if (!j) return { why: "noplan", ...o };
  o.id = +j.id; o.cu = j.cu; o.plan = planOf(j.pr);
  if (!o.plan) return { why: "noplan", ...o };

  // 자른 장수. TIMESTAMP 에는 색인이 없어 30초 넘게 걸리므로 ID 로 최근 4만 줄(약 사흘)만 읽는다
  const cuts = async (w) => {
    const r = await sql(`SELECT MOVELENSV mv FROM LEVELING_DATA WHERE ${w} ORDER BY ID`);
    let n = 0;
    for (let i = 1; i < r.length; i++) if (r[i - 1].mv - r[i].mv > 100) n++;
    return n;
  };
  o.n = await cuts(`ID > ${+L.id - 40000} AND ID <= ${+L.id} AND COIL_ID=${q(L.coil)}`);
  o.blank = await cuts(`ID >= ${+L.id} AND ID <= ${+last.id}`);
  if (o.n + o.blank >= o.plan * .9) return { why: "finished", ...o };
  return { why: verdict(), ...o };
}
