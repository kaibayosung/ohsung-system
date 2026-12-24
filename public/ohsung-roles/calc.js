/* 하루 계산 — 그린ERP 기준. raw 와 날짜만 넣으면 같은 답이 나온다(화면과 따로 시험할 수 있게 분리).
   발주   = 그린ERP 작업지시서 상세. 같은 일이 며칠에 걸쳐 새 번호로 다시 발행되므로
            회사·코일·규격·무게가 같고 앞 번호가 사라진 줄은 '넘어온 일'이지 새 발주가 아니다.
   끝남   = 그린ERP 생산일계표에 올라온 것 + 현장에서 완료했지만 아직 그린ERP에 안 올라온 것 */
(function(g){
const LINES=['SLITING','SLITING2','LEVELLING'], BACK=14, CAP=1000000; // CAP: 한 줄이 100만 원을 넘으면 잘못 적힌 금액으로 보고 합계에서 뺌(작업현황 대시보드와 같은 기준)
const norm=t=>t==='LEVELING'?'LEVELLING':t;
const add=(d,n)=>{const x=new Date(d+'T00:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);};
const num=v=>v==null||v===''?null:+v;
const same=r=>[r.company_name,r.product_name,r.spec||'',num(r.used_weight)??''].join('|');
const no=(d,n,w)=>d+'#'+n+'#'+norm(w);
function kg(r){const u=+r.used_weight||0,o=+r.original_weight||0;return u>0&&(o<=0||u<=o*1.05)?u:o;}
function calc(raw,D,today){
  const isToday=D===today, jo=new Map(), floor=new Map(), link=new Map();
  raw.jo.forEach(j=>jo.set(no(j.joborder_date,j.joborder_no,j.work_type),j));
  raw.floor.forEach(f=>floor.set(f.source_id,f));
  raw.log.forEach(l=>link.set(l.mdate+'#'+l.mjunp,l.dashboard_erp_id));
  const seen=new Set();
  const all=raw.det.filter(r=>LINES.includes(norm(r.work_type))).map(r=>{const k=no(r.joborder_date,r.joborder_no,r.work_type);seen.add(k);return Object.assign({},r,{key:k,line:norm(r.work_type),j:jo.get(k)||null});});
  // 상세가 아직 안 온 지시도 빠뜨리지 않는다
  raw.jo.forEach(j=>{const k=no(j.joborder_date,j.joborder_no,j.work_type);if(!seen.has(k)&&LINES.includes(norm(j.work_type)))all.push({id:0,joborder_no:j.joborder_no,joborder_date:j.joborder_date,company_name:j.company_name,line:norm(j.work_type),key:k,j,bare:true});});
  all.sort((a,b)=>a.joborder_date<b.joborder_date?-1:a.joborder_date>b.joborder_date?1:(+a.joborder_no)-(+b.joborder_no));
  const groups=new Map();all.forEach(r=>{const k=r.bare?r.key:same(r);(groups.get(k)||groups.set(k,[]).get(k)).push(r);});
  groups.forEach(a=>a.forEach((r,i)=>{
    r.prev=a.slice(0,i).reverse().find(p=>!p.j&&p.joborder_date<r.joborder_date&&p.joborder_date>=add(r.joborder_date,-BACK))||null;
    r.next=a.slice(i+1).find(n=>n.joborder_date>r.joborder_date&&n.joborder_date<=add(r.joborder_date,BACK))||null;
    r.twin=!r.j&&a.some((n,k)=>k!==i&&n.joborder_date===r.joborder_date&&(n.j||k>i));}));
  const first=r=>{while(r.prev)r=r.prev;return r.joborder_date;};
  const fl=r=>{const f=floor.get(link.get(r.joborder_date+'#'+r.joborder_no));return f&&norm(f.work_type)?f:null;};
  const out=(r,x)=>Object.assign({key:r.key,no:r.joborder_no,date:r.joborder_date,co:r.company_name||'(회사 모름)',coil:r.product_name||'',spec:r.spec||'',kg:r.bare?null:kg(r),amt:num(r.amount),rule:r.process_rule||'',memo:r.j&&r.j.memo||'',line:r.line,since:first(r),at:r.synced_at||null,bare:!!r.bare},x);
  // 1) 발주
  const mine=all.filter(r=>r.joborder_date===D&&!r.twin), isNew=r=>!r.prev;
  // 뒷날 이어지지도, 남아 있지도 않은 줄 = 취소·변경
  const cancelled=mine.filter(r=>!r.j&&!r.next&&isNew(r)).map(r=>out(r));
  const orders=mine.filter(r=>isNew(r)&&(r.j||r.next));
  // 2) 작업량
  const work=new Map(), slipOf=new Map();
  raw.slip.filter(s=>s.slip_date===D&&LINES.includes(norm(s.work_type))).forEach(s=>slipOf.set(s.slip_no,s));
  const used=new Set();
  all.forEach(r=>{if(r.j&&r.j.prod_date===D){const s=slipOf.get(r.j.prod_slip_no);if(s)used.add(s.slip_no);const f=fl(r);
    work.set(r.key,out(r,{st:'done',amt:s?num(s.amount):num(r.amount),f}));}});
  slipOf.forEach(s=>{if(!used.has(s.slip_no))work.set('s'+s.slip_no,{key:'s'+s.slip_no,no:'',date:D,co:s.company_name||'(회사 모름)',coil:'',spec:'',kg:null,amt:num(s.amount),rule:'',memo:'',line:norm(s.work_type),since:D,st:'done',slip:true});});
  // 그날 끝에 남아 있던 일: 그날까지 나온 지시 가운데 그날까지 안 끝난 것 (같은 일은 가장 뒤 번호 하나만)
  all.forEach(r=>{
    if(r.joborder_date>D||r.joborder_date<add(D,-10)||r.twin||work.has(r.key))return;
    let open;
    if(r.j){const fin=r.j.prod_date||(/완료/.test(r.j.status||'')?r.joborder_date:null);open=!fin||fin>D;}
    else open=!!r.next&&r.next.joborder_date>D;
    if(!open)return;
    const f=fl(r), day=f&&f.update_time?f.update_time.slice(0,10):null; let st='wait';
    if(f&&f.status==='완료'&&day&&day<=D&&r.j&&!r.j.prod_date){if(day<D)return;st='done';}
    else if(isToday&&f&&f.status==='진행중')st='run';
    work.set(r.key,out(r,{st,f,floorOnly:st==='done'}));});
  const W=[...work.values()];
  W.forEach(w=>{const f=w.f;delete w.f;if(f){const hm=t=>t&&t.slice(0,10)===D?t.slice(11,16):null;w.t0=f.status!=='준비'?hm(f.started_at):null;w.t1=f.status==='완료'?hm(f.update_time):null;}w.carried=w.since<D;});
  const sum=a=>({n:a.length,kg:a.reduce((s,x)=>s+(x.kg||0),0),amt:a.reduce((s,x)=>s+(x.amt>CAP?0:x.amt||0),0)});
  const stOf=new Map(W.map(w=>[w.key,w.st]));
  const O=orders.map(r=>out(r,{st:stOf.get(r.key)||'wait'}));
  const h=raw.hol.find(x=>x.holiday_date===D);
  const days=[...new Set(raw.det.map(r=>r.joborder_date))].filter(d=>d<D).sort();
  return {D,isToday,orders:O,cancelled,work:W,sum,holiday:h?h.name:null,lastDay:days.pop()||null,LINES};
}
g.dayCalc=calc;g.DAY_CAP=CAP;g.dayAdd=add;
})(typeof window!=='undefined'?window:globalThis);
