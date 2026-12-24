/* 담당자별 한 페이지 (실장 · 영업이사 · 대표 · 장비 운영자)
   자료: 그린ERP 거울 표(greenp_*)·현장 작업 상태(leveler_jobs)는 직원 로그인 권한으로 직접 읽고,
         슬리터 2·레벨링 장비 값은 라인 화면(slitter2-line.html)과 같은 함수에서 읽음. 여기서는 읽기만 함.
   기록(배치·확인함·연락 끝·도움 등): 표 role_records 가 있을 때만 단추가 켜짐. 없으면 '저장할 곳 준비 전'으로 보임. */
(function(){
const DB='https://mnlnbwcbgfgftdgawanh.supabase.co',REST=DB+'/rest/v1/',FN=DB+'/functions/v1';
const $=s=>document.querySelector(s);
/* ===== 정해 둔 값 (바꾸려면 여기만) ===== */
const CFG={
  salesMoney:false,   // 영업이사 화면에 금액을 보일지. 관리자는 화면 위 단추로 잠깐 켜 볼 수 있음
  oldDays:90,         // 이만큼 지나도 못 나간 코일 = '석 달 넘음'
  stockOld:180,       // 재고 '반년 넘음'
  stopMin:10,         // 슬리터 2가 작업 중에 이만큼(분) 멈추면 이상한 것에 올림
  carriedDays:3       // 이만큼 넘어온 일 = 이상한 것
};
const ROLES={me:'나 (실장)',sales:'영업이사',ceo:'대표',operator:'운영자'};
const LINES=[{k:'s1',wt:'SLITING',n:'슬리터 1',e:'Slitter 1'},{k:'s2',wt:'SLITING2',n:'슬리터 2',e:'Slitter 2'},{k:'lv',wt:'LEVELLING',n:'레벨링',e:'Leveling'}];
const REG={s1:'slitter1-defect-register.html',s2:'slitter2-defect-register.html',lv:'leveling-defect-register.html'};
/* ===== 도구 ===== */
const NOWK=()=>Date.now()+9*3600e3,iso=ms=>new Date(ms).toISOString(),today=()=>iso(NOWK()).slice(0,10),hhmm=()=>iso(NOWK()).slice(11,16);
const add=dayAdd,esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const W=n=>Math.round(n).toLocaleString('ko-KR'),man=v=>W(v/1e4),ton=kg=>{const t=kg/1000;return (t&&t<10?Math.round(t*10)/10:Math.round(t)).toLocaleString('ko-KR')+'톤';};
const co=s=>String(s||'').replace(/\(주\)|㈜|주식회사|\(유\)/g,'').trim()||'(이름 없음)';
const md=d=>d?+d.slice(5,7)+'월 '+ +d.slice(8,10)+'일':'-',wd=d=>'일월화수목금토'[new Date(d+'T00:00:00Z').getUTCDay()];
const gap=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/864e5);
const pms=v=>v?Date.parse(String(v).slice(0,19).replace(' ','T')+'Z'):null; // 'Z'가 붙어도 한국 시각
const thk=s=>{const m=String(s||'').match(/^([\d.]+)X/i);return m?+m[1]:null;},thkT=s=>{const t=thk(s);return t?t+' mm':'';};
function estLen(kg,spec){const m=String(spec).match(/^([\d.]+)X(\d+)/i);if(!m)return null;const t=+m[1]/1000,w=+m[2]<=10?{3:.914,4:1.219,5:1.524,6:1.829}[+m[2]]:+m[2]/1000;return t>0&&w>.3?kg/(t*w*7850):null;}
const med=a=>{if(!a.length)return null;a=[...a].sort((x,y)=>x-y);return a[a.length>>1];};
const sum=(a,f)=>a.reduce((s,x)=>s+(+f(x)||0),0),group=(a,f)=>{const m=new Map();a.forEach(x=>{const k=f(x);(m.get(k)||m.set(k,[]).get(k)).push(x);});return m;};
/* ===== 자료 읽기 ===== */
const ses=()=>{try{return JSON.parse(localStorage.getItem('sb-mnlnbwcbgfgftdgawanh-auth-token'))||{};}catch(e){return {};}};
const ANON=window.STAFF_KEY;
const head=x=>Object.assign({apikey:ANON,Authorization:'Bearer '+(ses().access_token||'')},x||{});
async function get(q){let out=[];for(let o=0;;o+=1000){const r=await fetch(REST+q+'&limit=1000&offset='+o,{headers:head()});
  if(r.status===401){if(!sessionStorage.getItem('rp-re')){sessionStorage.setItem('rp-re','1');location.reload();}throw new Error('로그인이 끝났습니다. 화면을 새로 고쳐 주세요.');}
  if(!r.ok)throw new Error('자료를 읽지 못했습니다 ('+r.status+')');const a=await r.json();out=out.concat(a);if(a.length<1000)return out;}}
async function fn(p){const c=new AbortController(),t=setTimeout(()=>c.abort(),25000);try{const r=await fetch(FN+p,{cache:'no-store',signal:c.signal,headers:head()});const d=await r.json();if(!r.ok||d.ok===false)throw new Error(d.error||r.status);return d;}finally{clearTimeout(t);}}
const SQL=async s=>(await fn('/leveler-explore?sql='+encodeURIComponent(s))).rows||[];

let R={},D=null,ERR='',S={role:'me',cust:null,money:CFG.salesMoney,lang:'both',line:'s2',toast:null},REC=null,busy=false;
try{const p=JSON.parse(localStorage.getItem('rp-pref')||'{}');if(p.line)S.line=p.line;if(p.lang)S.lang=p.lang;}catch(e){}
const pref=()=>{try{localStorage.setItem('rp-pref',JSON.stringify({line:S.line,lang:S.lang}));}catch(e){}};

async function loadERP(){
  const T=today(),from=T.slice(0,8)+'01',pm=add(from,-1).slice(0,8)+'01',a100=add(T,-100),start=pm<a100?pm:a100;
  const [slips,hol,syn]=await Promise.all([
    get(`greenp_production?select=id,slip_no,slip_date,company_name,company_code,amount,work_type&slip_date=gte.${start}&order=id`),
    get(`kr_holidays?select=holiday_date,name&holiday_date=gte.${add(T,-40)}&holiday_date=lte.${T}&order=holiday_date`),
    fetch(REST+'greenp_sync_logs?select=synced_at&target_table=eq.greenp_joborders&status=eq.%EC%84%B1%EA%B3%B5&order=id.desc&limit=1',{headers:head()}).then(r=>r.ok?r.json():[])]);
  const h=hol.find(x=>x.holiday_date===T),dow=new Date(T+'T00:00:00Z').getUTCDay();
  const has=(await get(`greenp_joborders?select=id&joborder_date=eq.${T}&order=id`)).length||slips.some(s=>s.slip_date===T);
  const days=[...new Set(slips.map(s=>s.slip_date))].filter(d=>d<T).sort();
  const day=has?T:days[days.length-1]||T;
  const why=has?'':h?`오늘은 쉬는 날(${h.name})`:dow===0||dow===6?'오늘은 쉬는 날':'오늘 지시는 아직 없음';
  const a=add(day,-24),z=add(day,14),f=add(day,-10);
  const [det,jo,floor,log,uns,inv,out,recent]=await Promise.all([
    get(`greenp_joborder_detail?select=id,joborder_no,joborder_date,work_type,company_name,product_name,spec,used_weight,original_weight,amount,process_rule,synced_at&joborder_date=gte.${a}&joborder_date=lte.${z}&order=id`),
    get(`greenp_joborders?select=id,joborder_no,joborder_date,work_type,company_name,company_code,status,prod_date,prod_slip_no,memo&joborder_date=gte.${a}&joborder_date=lte.${z}&order=id`),
    get(FQ(T)),
    get(`dashboard_sync_log?select=id,mjunp,mdate,dashboard_erp_id&dashboard_erp_id=not.is.null&mdate=gte.${f}&mdate=lte.${day}&order=id`),
    get('greenp_unshipped?select=id,company_name,company_code,production_date,product_name,spec,original_weight&order=id'),
    get('greenp_inventory?select=id,customer_name,company_code,product_name,spec,remaining_weight,received_date&order=id'),
    get(`greenp_outbound?select=id,outbound_date,company_name,company_code,product_name,weight&outbound_date=eq.${day}&order=id`),
    get(`greenp_joborders?select=id,company_code,joborder_date&joborder_date=gte.${add(T,-CFG.oldDays)}&order=id`)]);
  const calc=dayCalc({det,jo,slip:slips.filter(s=>s.slip_date===day),floor:floor.filter(x=>x.work_date>=f),log,hol},day,T);
  const code=new Map();jo.forEach(j=>code.set(co(j.company_name),j.company_code));
  Object.assign(R,{T,day,why,slips,floor,uns,inv,out,recent,calc,code,syn:syn[0]&&iso(Date.parse(syn[0].synced_at)+9*3600e3)});
  /* 같은 회사가 코드 두 개로 나뉜 곳(예: 태경스틸)은 한 회사로 모음 */
  const nm=new Map(),al=new Map(),all=[...slips,...jo,...uns,...inv,...out];
  all.forEach(x=>{const n=co(x.company_name||x.customer_name);(nm.get(n)||nm.set(n,new Set()).get(n)).add(x.company_code);});
  nm.forEach(s=>{const a=[...s].filter(Boolean).sort();a.forEach(c=>al.set(c,a[0]));});
  R.codes=k=>[...al].filter(x=>x[1]===k).map(x=>x[0]);
  [...all,...recent].forEach(x=>{x.company_code=al.get(x.company_code)||x.company_code;});
  code.clear();jo.forEach(j=>code.set(co(j.company_name),j.company_code));
  R.at=hhmm();
}
/* 장비: 하루치를 1분 단위로 묶어 읽음 */
const PQ=(d)=>`SELECT LEFT(TIMESTAMP,16) m,COIL_ID c,MAX(LINE_SPEED_VALUE) v,MAX(LENGTH) len,COUNT(*) n FROM plc_data WHERE TIMESTAMP>='${d}' AND TIMESTAMP<'${add(d,1)}' GROUP BY LEFT(TIMESTAMP,16),COIL_ID ORDER BY m`;
const coilNo=c=>c&&!/^0+$/.test(c)?c:null;
function s2coils(rows){const m=new Map();for(const r of rows){const c=coilNo(r.c);if(!c)continue;const t=pms(String(r.m).slice(0,16)+':00'),v=+r.v||0,len=+r.len||0;
    let g=m.get(c);if(!g)m.set(c,g={c,run:[],base:0,last:0,a:t});g.b=t;if(len<g.last-50){g.base+=g.last;}g.last=len;g.len=g.base+len;if(v>0)g.run.push([t,v]);}
  for(const g of m.values()){g.stops=[];for(let i=1;i<g.run.length;i++){const mn=(g.run[i][0]-g.run[i-1][0])/6e4-1;if(mn>=CFG.stopMin)g.stops.push({t:g.run[i-1][0]+6e4,mn:Math.round(mn)});}
    const v=g.run.map(x=>x[1]).filter(x=>x>30);g.spd=v.length>=5?sum(v,x=>x)/v.length:null;}
  return [...m.values()];}
const FQ=T=>`leveler_jobs?select=source_id,work_date,work_type,company_name,product_name,specification,used_weight,process_rule,status,started_at,update_time&work_date=gte.${add(T,-60)}&order=source_id`;
async function loadPLC(){
  const jobs=[];
  if(S.role==='me'||S.role==='operator'){const d=S.role==='me'?R.day:today();
    if(S.role==='me'||S.line==='s2')jobs.push(SQL(PQ(d)).then(x=>{R.s2={d,co:s2coils(x),rows:x.length};R.s2err='';}).catch(()=>{R.s2err='1';}));
    jobs.push(SQL('SELECT TIMESTAMP t,COIL_ID c,LINE_SPEED_VALUE v,LENGTH len FROM plc_data ORDER BY ID DESC LIMIT 1').then(x=>{R.s2last=x[0];}).catch(()=>{R.s2err='1';}));
    jobs.push(SQL('SELECT TIMESTAMP t,COIL_ID c,BOXIDX b,MOVELENSV mv FROM LEVELING_DATA ORDER BY ID DESC LIMIT 60').then(x=>{R.lvlast=x;R.lverr='';}).catch(()=>{R.lverr='1';}));
    if(S.role==='operator'&&S.line==='lv')jobs.push(fn('/leveling-status?mode=list&date='+d).then(x=>{R.lv=x;}).catch(()=>{R.lv=null;}));
    if(S.role==='operator'&&S.line==='s2'&&!R.base)jobs.push(SQL(`SELECT COIL_ID c, AVG(LINE_SPEED_VALUE) s, COUNT(*) n FROM plc_data WHERE TIMESTAMP>='${add(d,-45)}' AND LINE_SPEED_VALUE>30 GROUP BY COIL_ID`).then(x=>{R.base=x.filter(r=>coilNo(r.c)&&+r.n>=60);}).catch(()=>{}));}
  await Promise.all(jobs);
}
/* 고객 한 곳의 마지막 입고: 고객 이름으로 들어온 것 + 지금 재고·지시 코일이 다른 회사 이름으로 들어온 것 */
const INB=new Map();
async function loadInbound(code,coils){if(!code||INB.has(code))return;INB.set(code,null);const own0=R.codes(code);if(!own0.length)own0.push(code);
  try{const own=await fetch(REST+`greenp_inbound?select=inbound_date,company_name,product_name&company_code=in.(${own0.map(encodeURIComponent).join(',')})&order=inbound_date.desc&limit=200`,{headers:head()}).then(r=>r.ok?r.json():Promise.reject());
    const cs=[...new Set(coils)].filter(c=>/^[A-Za-z0-9_-]{5,}$/.test(c)).slice(0,120);
    const oth=cs.length?await fetch(REST+`greenp_inbound?select=inbound_date,company_name,company_code,product_name&product_name=in.(${cs.join(',')})&order=inbound_date.desc&limit=1000`,{headers:head()}).then(r=>r.ok?r.json():[]):[];
    const m=new Map();own.forEach(x=>{const k=co(x.company_name)+' 이름으로';const g=m.get(k)||m.set(k,{k,d:x.inbound_date,n:0}).get(k);if(x.inbound_date===g.d)g.n++;});
    oth.filter(x=>!own0.includes(x.company_code)).forEach(x=>{const k=co(x.company_name)+' 이름으로';const g=m.get(k)||m.set(k,{k,d:x.inbound_date,n:0}).get(k);if(x.inbound_date===g.d)g.n++;});
    INB.set(code,[...m.values()].sort((a,b)=>a.d<b.d?1:-1));}
  catch(e){INB.delete(code);INB.set(code,'err');}
  draw();}
/* ===== 기록 표 ===== */
async function loadRec(){try{const r=await fetch(REST+`role_records?select=id,day,kind,key,val,by_name,created_at&deleted_at=is.null&day=gte.${add(today(),-30)}&order=id&limit=1000`,{headers:head()});REC=r.ok?await r.json():null;}catch(e){/* 잠깐 끊긴 것이면 앞 상태 그대로 */}}
const recs=(k,d)=>(REC||[]).filter(x=>x.kind===k&&(!d||x.day===d));
async function save(kind,key,val,msg){
  try{const r=await fetch(REST+'role_records',{method:'POST',headers:head({'Content-Type':'application/json',Prefer:'return=representation'}),body:JSON.stringify({day:today(),kind,key:String(key),val,by_name:window.STAFF&&window.STAFF.name||null})});
    if(!r.ok)throw 0;const [x]=await r.json();REC.push(x);close();toast(msg||'적었습니다',()=>undo(x.id));}
  catch(e){close();toast('저장하지 못했습니다. 다시 눌러 주세요.');}}
async function undo(id){try{const r=await fetch(REST+'role_records?id=eq.'+id,{method:'PATCH',headers:head({'Content-Type':'application/json',Prefer:'return=representation'}),body:JSON.stringify({deleted_at:new Date().toISOString()})});if(!r.ok||!(await r.json()).length)throw 0;REC=REC.filter(x=>x.id!==id);toast('되돌렸습니다');}catch(e){toast('되돌리지 못했습니다. 다시 눌러 주세요.');}}
let undoFn=null,tm;const toast=(m,f)=>{S.toast=m;undoFn=f||null;clearTimeout(tm);tm=setTimeout(()=>{S.toast=null;const t=$('#toast');if(t)t.remove();},8000);draw();};
const NOREC='<span class="s">기록을 저장할 곳이 아직 없습니다</span>';

/* ===== 계산 ===== */
function lineSum(){return LINES.map(l=>{const w=R.calc.work.filter(x=>x.line===l.wt),c=s=>w.filter(x=>x.st===s);return Object.assign({},l,{d:c('done').length,run:c('run').length,w:c('wait').length,t:w.length,wait:c('wait'),done:c('done')});});}
function anomalies(){const o=[],c=R.calc;
  if(R.s2&&R.s2.d===R.day)for(const g of R.s2.co)if(g.stops.length){const f=[...R.floor].reverse().find(x=>x.product_name===g.c&&x.work_type==='SLITING2');
    const big=[...g.stops].sort((a,b)=>b.mn-a.mn);
    o.push({id:'stop:'+g.c,w:big[0].mn,c:'bad',t:`슬리터 2가 작업 중에 ${big[0].mn}분 멈췄습니다`,m:g.stops.slice(0,3).map(s=>`${iso(s.t).slice(11,16)}부터 ${s.mn}분`).join(', '),d:`${f?co(f.company_name)+' · ':''}${g.c}${f?' · '+thkT(f.specification):''}${f&&/2번|두번/.test(f.process_rule||'')?' · 두 번 감는 작업':''}`});}
  o.sort((a,b)=>b.w-a.w);o.splice(2);
  const from=add(R.day,-35),ds=[...new Set(R.slips.filter(s=>s.slip_date<R.day&&s.slip_date>=from).map(s=>s.slip_date))].length||1;
  for(const l of lineSum()){const avg=R.slips.filter(s=>s.work_type===l.wt&&s.slip_date<R.day&&s.slip_date>=from).length/ds;
    if(l.w+l.run>=5&&avg&&(l.w+l.run)>avg*1.5)o.push({id:'back:'+l.k+R.day,c:'warn',t:`${l.n}에 일이 많이 남았습니다`,m:`${l.w+l.run}건 남음 · 평소 하루 ${avg.toFixed(1).replace('.0','')}건`,d:[...group(l.wait,x=>co(x.co))].sort((a,b)=>b[1].length-a[1].length).slice(0,3).map(([n,a])=>`${n} ${a.length}건`).join(', ')});}
  const old=c.work.filter(x=>x.st==='wait'&&gap(x.since,R.day)>=CFG.carriedDays);
  if(old.length){const g=old.sort((a,b)=>a.since<b.since?-1:1)[0];o.push({id:'carry:'+R.day,c:'warn',t:`${CFG.carriedDays}일 넘게 넘어온 일이 있습니다`,m:`${old.length}건`,d:`가장 오래된 것은 ${md(g.since)}부터 · ${co(g.co)} ${g.coil}`});}
  const u=R.uns.filter(x=>gap(x.production_date,R.T)>CFG.oldDays);
  if(u.length){const g=[...group(u,x=>x.company_code)].sort((a,b)=>b[1].length-a[1].length);o.push({id:'uns:'+R.day.slice(0,7),c:'warn',t:'석 달 넘게 못 나간 코일이 있습니다',m:`${u.length}개 · ${ton(sum(u,x=>x.original_weight))} · 고객 ${g.length}곳`,d:g.slice(0,3).map(([,a])=>`${co(a[0].company_name)} ${a.length}개`).join(', ')});}
  const ng=c.work.filter(x=>x.amt>DAY_CAP);if(ng.length)o.unshift({id:'amt:'+R.day,c:'bad',t:'금액이 너무 큰 실적이 있습니다',m:`${ng.length}건 · 합계에서 뺐습니다`,d:co(ng[0].co)+' '+ng[0].coil});
  if(R.syn&&!R.why&&hhmm()>='09:10'&&hhmm()<='17:00'&&(NOWK()-Date.parse(R.syn))/6e4>40)o.unshift({id:'syn:'+R.syn,c:'bad',t:'그린ERP 자료가 늦고 있습니다',m:`마지막으로 읽은 때 ${R.syn.slice(11,16)}`,d:'화면의 숫자가 지금과 다를 수 있습니다.'});
  return o.slice(0,5);}
function customers(){if(R.cust&&R.cust.at===R.at)return R.cust.list;const m=new Map(),g=(k,n)=>m.get(k)||m.set(k,{k,n:co(n),inv:[],uns:[],out:[],ord:[],work:[],last:null}).get(k);
  R.inv.forEach(x=>g(x.company_code,x.customer_name).inv.push(x));R.uns.forEach(x=>g(x.company_code,x.company_name).uns.push(x));R.out.forEach(x=>g(x.company_code,x.company_name).out.push(x));
  const kc=n=>R.code.get(co(n));R.calc.orders.forEach(x=>{const k=kc(x.co);k&&g(k,x.co).ord.push(x);});R.calc.work.forEach(x=>{const k=kc(x.co);k&&g(k,x.co).work.push(x);});
  R.slips.forEach(s=>{if(s.slip_date>=add(R.T,-60))g(s.company_code,s.company_name);});
  R.recent.forEach(x=>{const c=m.get(x.company_code);if(c&&(!c.last||x.joborder_date>c.last))c.last=x.joborder_date;});
  const mon=R.day.slice(0,7);m.forEach(c=>{c.old=c.uns.filter(x=>gap(x.production_date,R.T)>CFG.oldDays);c.m=sum(R.slips.filter(s=>s.company_code===c.k&&s.slip_date.slice(0,7)===mon&&+s.amount<=DAY_CAP),s=>s.amount);c.kg=sum(c.inv,x=>x.remaining_weight);c.sold=c.inv.filter(x=>x.received_date&&gap(x.received_date,R.T)>CFG.stockOld);
    const n=c.uns.length-c.old.length;c.call=c.old.length?{p:1000+c.old.length,w:`석 달 넘게 못 나간 코일 ${c.old.length}개`,a:'언제 실어 갈지 묻기'}:n>=5?{p:500+n,w:`작업이 끝난 코일 ${n}개가 기다림`,a:'실어 가시라고 알리기'}:c.inv.length&&!c.last?{p:c.kg/1000,w:`맡긴 코일 ${ton(c.kg)}, 석 달 넘게 일 없음`,a:'쓸 계획 묻기'}:null;});
  const list=[...m.values()].sort((a,b)=>b.work.length-a.work.length||b.m-a.m||b.kg-a.kg);R.cust={at:R.at,list};return list;}
/* 라인 하나의 지금 상태 (운영자·실장 화면이 같이 씀) */
function lineNow(k){const l=LINES.find(x=>x.k===k),T=today(),now=NOWK(),fl=R.floor.filter(x=>x.work_type===l.wt||(k==='lv'&&x.work_type==='LEVELING'));
  const upd=x=>String(x.update_time||'').slice(0,10),done=fl.filter(x=>x.status==='완료'&&upd(x)===T),run=fl.filter(x=>x.status==='진행중'&&String(x.started_at||'').slice(0,10)===T).pop()||null;
  const wait=fl.filter(x=>x.status==='준비'&&x.work_date===T),byCoil=c=>c&&[...fl].reverse().find(x=>x.product_name===c)||null;
  const o={l,done:new Set(done.map(x=>x.product_name+x.used_weight)).size,wait,st:'off',cur:null,last:null,p:null,pt:'',sp:null};
  if(k==='s1'){o.last=done.length?done.map(x=>x.update_time).sort().pop():null;
    if(run){o.st='run';o.cur=run;const el=Math.max(0,Math.round((now-pms(run.started_at))/6e4));o.el=el;const t=thk(run.specification);
      const ds=fl.filter(x=>x.status==='완료'&&x.started_at&&x.update_time&&Math.abs(thk(x.specification)-t)<=t*.1).map(x=>(pms(x.update_time)-pms(x.started_at))/6e4).filter(m=>m>=3&&m<=180);
      o.usual=ds.length>=5?Math.round(med(ds)):null;if(o.usual)o.p=Math.min(100,el/o.usual*100);}}
  else if(k==='s2'){const r=R.s2last;if(r){const fresh=Math.abs(now-pms(r.t))<9e4;o.last=r.t;const c=coilNo(r.c);if(fresh){o.st=+r.v>0?'run':'stop';}
      const g=c&&R.s2&&R.s2.d===T&&R.s2.co.find(x=>x.c===c);if(fresh&&c){o.cur=byCoil(c)||{product_name:c};if(g){const tot=g.base+(+r.len||0);o.len=Math.round(tot);const e=o.cur.used_weight?estLen(+o.cur.used_weight,o.cur.specification):null;if(e){o.p=Math.min(100,tot/e*100);o.est=Math.round(e/10)*10;}}}
      if(o.st==='stop'&&R.s2&&R.s2.d===T){const t=Math.max(0,...R.s2.co.flatMap(x=>x.run.length?[x.run[x.run.length-1][0]]:[]));if(t)o.stop=Math.max(1,Math.round((now-t)/6e4-1));}
      if(o.st==='run'&&g&&R.base){const v=g.run.slice(-5).map(x=>x[1]).filter(x=>x>30),t=thk(o.cur.specification);const bs=t?R.base.filter(b=>{const f=byCoil(b.c);const q=f&&thk(f.specification);return q&&Math.abs(q-t)<=t*.1;}).map(b=>+b.s):[];
        if(v.length>=3&&bs.length>=3){const a=sum(v,x=>x)/v.length,b=med(bs),q=(a-b)/b;o.sp={k:q>=.1?'빠름':q<=-.1?'느림':'평소와 같음',e:q>=.1?'FAST':q<=-.1?'SLOW':'NORMAL',up:q>=.1?1:q<=-.1?-1:0,d:`1분에 ${Math.round(a)} m · 평소 ${Math.round(b)} m`,de:`${Math.round(a)} m/min · usual ${Math.round(b)}`};}}}}
  else{const a=R.lvlast||[];if(a.length){const r=a[0],fresh=Math.abs(now-pms(r.t))<9e4,c=coilNo(r.c);o.last=r.t;const v=a.filter(x=>pms(r.t)-pms(x.t)<=6e4).map(x=>+x.mv).filter(isFinite),mv=v.length?Math.max(...v)-Math.min(...v):0;
      if(fresh){o.st=mv>20?'run':'stop';if(c){o.cur=byCoil(c)||{product_name:c};const q=R.lv&&[R.lv.running,...(R.lv.done||[])].find(x=>x&&x.coil===c);if(q&&q.sheets!=null){o.len=q.sheets;o.unit='장';const n=[...String(o.cur.process_rule||'').matchAll(/\d+\s*[X*]\s*\d+\s*=\s*(\d+)|나머지\s*\(?(\d+)\)?/gi)].reduce((s,m)=>s+ +(m[1]||m[2]),0);if(n>=q.sheets){o.est=n;o.p=q.sheets/n*100;}}}}}}
  if(o.cur&&!run)o.cur=Object.assign({},o.cur);
  const cn=o.cur&&o.cur.product_name;o.next=wait.filter(x=>x.product_name!==cn);
  return o;}

/* ===== 그리기 ===== */
const bar=(p,c='var(--ok)',h=14)=>`<span class="b" style="height:${h}px;border-radius:${h/2}px"><i style="width:${Math.max(0,Math.min(100,p||0))}%;background:${c}"></i></span>`;
const kl=(a,b,cl='')=>`<span class="hd" style="font-size:17px"><span class="mute ell">${a}</span><b class="${cl}" style="white-space:nowrap">${b}</b></span>`;
const num=(a,u,cl='',f=52)=>`<span class="n ${cl}" style="font-size:${f}px">${a}<u style="font-size:.42em">${u}</u></span>`;
const isLive=()=>R.day===R.T;
const D8=()=>isLive()?'오늘':md(R.day);
const when=()=>`<span class="tag ${R.why?'y':'ex'}">${R.why?`${R.why} · ${md(R.day)} (${wd(R.day)}) 자료`:`${R.syn?'그린ERP '+R.syn.slice(11,16)+' 기준':'오늘'}`}</span>`;
/* 나 */
function vMe(){const c=R.calc,L=lineSum(),S0=s=>c.sum(c.work.filter(w=>w.st===s)),d=S0('done'),w=c.sum(c.work.filter(x=>x.st!=='done')),o=c.sum(c.orders),A=anomalies(),done=new Map(recs('abn').map(x=>[x.key,x])),AA=A.filter(x=>!done.has(x.id));
  const by=[...group(c.orders,x=>co(x.co))].map(([n,a])=>[n,a.length]).sort((a,b)=>b[1]-a[1]),top=by.slice(0,by.length>6?5:6),rest=by.slice(top.length),mx=by.length?by[0][1]:1;
  const chip=l=>{if(l.t&&!l.w&&!l.run)return '<b class="ok">● 다 끝남</b>';if(!isLive())return '';const n=lineNow(l.k);if(l.k==='s1')return n.st==='run'?'<b class="ok">● 작업 중</b>':'시작 기록 없음';
    if((l.k==='s2'&&R.s2err)||(l.k==='lv'&&R.lverr))return '장비 값 못 읽음';if(l.k!=='s1'&&!(l.k==='s2'?R.s2last:R.lvlast))return '읽는 중';return n.st==='run'?'<b class="ok">● 움직이는 중</b>':n.st==='stop'?`<b class="warn">■ 멈춤${n.stop?` ${n.stop}분째`:''}</b>`:'꺼져 있음';};
  const crew=recs('crew'),cd=k=>crew.filter(x=>x.key===k&&x.day===today()).pop(),any=LINES.some(l=>cd(l.k));
  return `<div class="top"><h1 style="font-size:28px">${isLive()?'오늘':md(R.day)} 현장</h1>${REC&&isAdmin()?'<button class="btn" data-a="ask">대표께 여쭐 일 올리기</button>':''}${when()}</div>
<div class="body" style="grid-template-columns:330px 1fr 410px;gap:14px"><div class="col" style="gap:14px">
<button class="c f1" data-a="kpi" data-v="new" style="gap:7px;justify-content:space-between;padding:16px 20px"><span class="hd"><span style="font-size:21px">새 발주</span><span class="mute">${ton(o.kg)}</span></span>${num(o.n,'건','',70)}
${top.map(([n,v])=>`<span style="display:grid;grid-template-columns:112px 1fr 26px;gap:8px;align-items:center;font-size:16px"><span class="ell">${esc(n)}</span>${bar(v/mx*100,'var(--acc)',11)}<b style="text-align:right">${v}</b></span>`).join('')}${rest.length?`<span class="s">그 밖에 ${rest.length}곳 ${sum(rest,x=>x[1])}건</span>`:''}${by.length?'':'<span class="s">새로 나온 작업지시가 없습니다</span>'}</button>
<div class="g" style="grid-template-columns:1fr 1fr">${[['left','남은 일',w,'warn'],['done','끝낸 일',d,'ok']].map(([k,t,x,cl])=>`<button class="c" data-a="kpi" data-v="${k}" style="gap:5px"><span class="t">${t}</span>${num(x.n,'건',cl,56)}<span class="s">${ton(x.kg)}</span></button>`).join('')}</div>
<div class="c" style="gap:8px"><div class="hd"><span class="t">오늘 누가 어디서</span>${REC&&!any?'<span class="s">아직 안 적었습니다</span>':''}</div>${REC?LINES.map(l=>{const v=cd(l.k);return `<button class="row sp" data-a="crew" data-v="${l.k}" style="background:var(--card2)"><span>${l.n}</span><span class="ell ${v?'ok':'acc'}">${v?esc(v.val.names):'눌러서 적기'}</span></button>`;}).join(''):NOREC}</div></div>
<div class="col" style="gap:14px">${L.map(l=>{const ch=chip(l),fin=l.t&&!l.w&&!l.run;return `<button class="c f1" data-a="line" data-v="${l.k}" style="padding:0;overflow:hidden"><span class="line" style="flex:1;background-image:linear-gradient(90deg,rgba(7,12,22,.82),rgba(7,12,22,.05) 45%),url(ohsung-roles/${l.k}.jpg);border-radius:0;display:block"><span style="position:absolute;left:18px;top:12px;font-size:26px;font-weight:900">${l.n}</span>${ch?`<span class="tag" style="position:absolute;right:14px;top:14px;background:#0a101d;font-size:17px">${ch}</span>`:''}</span><span style="padding:10px 18px 13px;display:grid;grid-template-columns:1fr auto;gap:6px 14px;align-items:end">${l.t?`<span class="n" style="font-size:34px">${l.d}<u>/ ${l.t} 끝남</u></span><b style="font-size:21px" class="${fin?'ok':'warn'}">${fin?'✓ 모두 끝':`${l.w+l.run}건 남음`}</b><span style="grid-column:1/-1">${bar(l.d/l.t*100,fin?'var(--ok)':'var(--acc)')}</span>`:'<b class="mute" style="font-size:21px">작업 없음</b>'}</span></button>`;}).join('')}</div>
<div class="c" style="gap:9px"><div class="hd"><span class="t" style="font-size:21px">이상한 것</span>${num(AA.length,'건',AA.length?'bad':'ok',36)}</div>${AA.map(x=>`<div style="background:var(--card2);border-left:6px solid var(--${x.c});border-radius:12px;padding:11px 14px;display:flex;flex-direction:column;gap:5px;flex:1;max-height:190px;justify-content:center"><b style="font-size:19px">${esc(x.t)}</b><b class="${x.c}" style="font-size:16px">${esc(x.m)}</b><span class="s">${esc(x.d)}</span>${REC?`<div style="display:flex;gap:8px"><button class="btn" data-a="abn" data-v="${esc(x.id)}" data-r="확인함">확인함</button><button class="btn" data-a="abn" data-v="${esc(x.id)}" data-r="잘못 잡음">잘못 잡음</button></div>`:''}</div>`).join('')||'<div class="ok" style="font-size:20px">✓ 이상한 것이 없습니다</div>'}${R.s2err?'<span class="s">슬리터 2 장비 값을 읽지 못해 멈춤은 못 살폈습니다</span>':''}${A.length>AA.length?`<button class="row acc" data-a="abns">확인한 ${A.length-AA.length}건 보기</button>`:''}</div></div>`;}
/* 영업이사 */
function vSales(){const L=customers(),done=new Set(recs('call',today()).map(x=>x.key)),calls=L.filter(c=>c.call&&!done.has(c.k)).sort((a,b)=>b.call.p-a.call.p),c=L.find(x=>x.k===S.cust)||L[0];if(!c)return '<div class="load">고객 자료가 없습니다</div>';
  const chips=L.slice(0,5);if(!chips.includes(c))chips[4]=c;
  const inb=INB.get(c.k);if(!INB.has(c.k))setTimeout(()=>loadInbound(c.k,[...c.work.map(x=>x.coil),...c.inv.map(x=>x.product_name)]));
  const w=s=>c.work.filter(x=>x.st===s),d=w('done').length,rn=w('run').length,wt=w('wait').length,tot=c.work.length,oAll=R.calc.orders.length,mAll=sum(R.slips.filter(s=>s.slip_date.slice(0,7)===R.day.slice(0,7)&&+s.amount<=DAY_CAP),s=>s.amount);
  const card=(k,t,...x)=>`<button class="c" data-a="tile" data-v="${k}" style="padding:15px 18px;justify-content:space-between"><span class="t" style="font-size:19px">${t}</span>${x.join('')}</button>`;
  const per=LINES.map(l=>[l,c.work.filter(x=>x.line===l.wt&&x.st!=='done')]).filter(x=>x[1].length),dd=x=>+x.slice(5,7)+'/'+ +x.slice(8,10);
  return `<div class="top"><h1 style="font-size:28px">고객 한눈에</h1><div style="display:flex;gap:6px">${chips.map(x=>`<button class="btn" data-a="cust" data-v="${esc(x.k)}" style="${x===c?'background:var(--ink);color:#0a101d':''}">${esc(x.n)}</button>`).join('')}<button class="btn acc" data-a="pick">다른 고객 찾기 ▾</button></div>${when()}</div>
<div class="body" style="grid-template-columns:372px 1fr;gap:14px"><div class="c" style="gap:9px;border:2px solid #f472b6"><div class="hd"><span class="t" style="font-size:21px;color:#f9a8d4">오늘 연락할 고객</span>${num(calls.length,'곳','',36)}</div>
${calls.slice(0,5).map(x=>`<div style="background:var(--card2);border-radius:12px;padding:10px 14px;display:flex;gap:10px;align-items:center;flex:1;max-height:150px"><button class="f1" data-a="cust" data-v="${esc(x.k)}"><b style="font-size:21px">${esc(x.n)}</b><br><span style="font-size:16px" class="mute">${x.call.w}</span><br><span style="font-size:17px" class="acc">${x.call.a}</span></button>${REC?`<button class="btn" style="padding:0 12px" data-a="called" data-v="${esc(x.k)}">연락 끝</button>`:''}</div>`).join('')||'<div class="t ok">✓ 연락할 곳이 없습니다</div>'}
${calls.length>5?`<button class="row acc" data-a="calls" style="justify-content:center">나머지 ${calls.length-5}곳 보기</button>`:''}</div>
<div style="display:grid;grid-template-rows:auto 1.05fr 1fr 1fr;gap:12px;min-height:0"><div class="hd"><span class="n ell" style="font-size:48px;line-height:1.15">${esc(c.n)}</span>${REC?'<button class="btn" data-a="memo">통화 내용 적기</button>':''}</div>
<div class="c" style="border:2px solid var(--acc);padding:16px 22px;justify-content:space-between"><div class="hd"><span class="t" style="font-size:20px">${D8()} 작업</span><span class="s">${tot?`모두 ${tot}건`:''}</span></div>
${tot?`<div style="display:grid;grid-template-columns:auto 1fr;gap:34px;align-items:center"><div style="display:flex;gap:28px">${num(d,'끝남','ok',74)}${rn?num(rn,'하는 중','acc',74):''}${num(wt,isLive()?'기다림':'남음','warn',74)}</div><div style="display:grid;gap:7px">${per.map(([l,a])=>`<button class="row sp" data-a="queue" style="background:var(--card2);padding:6px 16px;font-size:19px"><b>${l.n}</b><span><b class="warn">${a.length}건</b> · ${ton(sum(a,x=>x.kg))} 남음 &nbsp;<span class="acc">목록 ›</span></span></button>`).join('')||'<span class="ok" style="font-size:24px">✓ 맡은 일이 모두 끝났습니다</span>'}</div></div>${bar(d/tot*100,'var(--ok)',16)}`:`<div class="n mute" style="font-size:44px">작업 없음</div><span class="s">${c.last?'마지막 작업지시 '+md(c.last):'석 달 안에 작업지시가 없습니다'}</span>`}</div>
<div class="g" style="grid-template-columns:repeat(3,1fr)">${card('st','재고',num(c.inv.length,'코일'),bar(c.inv.length?100-c.sold.length/c.inv.length*100:0,'#5b6b8b',12),kl('무게',ton(c.kg))+kl('반년 넘은 것',c.sold.length+'코일',c.sold.length?'warn':''))}${card('in','마지막 입고',inb===undefined||inb===null?'<span class="mute">읽는 중입니다</span>':inb==='err'?'<span class="warn">읽지 못했습니다</span>':inb.length?num(dd(inb[0].d),inb[0].d.slice(0,4)!==R.T.slice(0,4)?inb[0].d.slice(0,4)+'년':'')+`<span style="display:grid;gap:3px">${inb.slice(0,3).map(x=>kl(esc(x.k),dd(x.d)+' · '+x.n+'코일')).join('')}</span>`:'<span class="mute">입고 기록이 없습니다</span>')}${card('or',D8()+' 발주',num(c.ord.length,'건'),bar(oAll?c.ord.length/oAll*100:0,'var(--acc)',12),kl('무게',c.ord.length?ton(sum(c.ord,x=>x.kg)):'없음')+kl('전체 발주',oAll+'건'))}</div>
<div class="g" style="grid-template-columns:repeat(3,1fr)">${card('un','출고',num(c.out.length,'건 나감'),kl('아직 못 나간 코일',c.uns.length+'개',c.uns.length?'warn':'')+kl('그중 석 달 넘은 것',c.old.length+'개',c.old.length?'bad':''))}${S.money?card('mo',+R.day.slice(5,7)+'월 금액',num(man(c.m),'만 원'),bar(mAll?c.m/mAll*100:0,'var(--ok)',12),kl('우리 전체 금액 중',(mAll?Math.round(c.m/mAll*100):0)+'%')):card('mo',+R.day.slice(5,7)+'월 금액',num('가림','','mute'),'<span class="s">금액을 보여 드릴지 아직 정하지 않았습니다</span>')}<div class="c" style="padding:15px 18px;justify-content:space-between;border-style:dashed;border-color:#6b7a94"><span class="hd"><span class="t" style="font-size:19px">수금</span><span class="tag y">확인 전</span></span><span style="font-size:20px">통장과 맞춘 뒤 금액이 나옵니다</span><span class="s">그린ERP에 입금 기록이 거의 없어 지금 금액은 맞지 않습니다</span></div></div></div></div>`;}
/* 대표 */
function vCeo(){const ok=R.slips.filter(s=>+s.amount<=DAY_CAP),day=group(ok,s=>s.slip_date),amt=d=>sum(day.get(d)||[],s=>s.amount),mo=R.day.slice(0,7),pm=add(mo+'-01',-1).slice(0,7),ds=[...day.keys()].filter(d=>d<=R.day&&amt(d)>0).sort(),A=ds.filter(d=>d.slice(0,7)===mo),B=ds.filter(d=>d.slice(0,7)===pm);
  const t=amt(R.day),mt=sum(A,amt),avg=A.length?mt/A.length:0,n=Math.min(A.length,B.length),bt=sum(B.slice(0,n),amt),at=sum(A.slice(0,n),amt),q=bt?(at-bt)/bt*100:null,mx=Math.max(...A.map(amt),1);
  const cum=a=>{let s=0;return a.map(d=>s+=amt(d));},ca=cum(A),cb=cum(B),my=Math.max(...ca,...cb.slice(0,A.length),1),N=Math.max(A.length-1,1),pt=a=>a.map((v,i)=>`${i*560/N+6},${206-v/my*186}`).join(' ');
  const c=R.calc,dn=c.sum(c.work.filter(w=>w.st==='done')),lf=c.sum(c.work.filter(w=>w.st!=='done')),df=t-avg;
  const bigK=[...group(ok.filter(s=>s.slip_date>=add(R.day,-90)),s=>s.company_code)].map(([k,a])=>[k,sum(a,s=>s.amount),a[0].company_name]).sort((a,b)=>b[1]-a[1])[0],dow=(new Date(R.day+'T00:00:00Z').getUTCDay()+6)%7,m0=add(R.day,-dow);
  const wk=bigK?[3,2,1,0].map(i=>{const s=add(m0,-7*i),e=add(s,dow);return [i?i===1?'지난주':i+'주 전':'이번 주',sum(ok.filter(x=>x.company_code===bigK[0]&&x.slip_date>=s&&x.slip_date<=e),x=>x.amount),new Set(ds.filter(x=>x>=s&&x<=e)).size];}):[],wm=Math.max(...wk.map(x=>x[1]),1),wd1=wk.length?wk[3][1]-wk[2][1]:0,same=wk.length&&wk[3][2]===wk[2][2];
  const asks=recs('ask').filter(x=>!recs('answer').some(a=>a.key===String(x.id))).slice(-3),ask=asks[0];
  return `<div class="top"><h1 style="font-size:30px">${md(R.day)} ${wd(R.day)}요일</h1>${when()}</div>
<div class="body" style="grid-template-columns:1.45fr 1fr;grid-template-rows:1.12fr 1fr;gap:14px">
<button class="c" data-a="day" style="background:linear-gradient(150deg,#0d3b33,#0f1728 70%);padding:22px 28px"><span class="hd" style="align-items:flex-start"><span><span style="font-size:24px">${isLive()?'오늘':'이날'} 가공한 금액</span><br>${num(man(t),'만 원','',112)}</span><span style="text-align:right;display:grid;gap:8px;font-size:24px"><span>끝낸 일 <b class="n" style="font-size:40px">${dn.n}</b>건 · ${ton(dn.kg)}</span><span class="mute">남은 일 ${lf.n}건 · ${ton(lf.kg)}</span></span></span>
<span class="${isLive()&&hhmm()<'17:00'?'mute':df>=0?'ok':'warn'}" style="font-size:25px">${isLive()&&hhmm()<'17:00'?'아직 일하는 중입니다 · 하루 평균 '+man(avg)+'만':Math.abs(df)<avg*.05?'하루 평균과 비슷합니다':`${df>=0?'▲':'▼'} 하루 평균보다 ${man(Math.abs(df))}만 ${df>=0?'많습니다':'적습니다'}`}</span>
<span style="flex:1;min-height:0;display:grid;grid-template-columns:repeat(${Math.max(A.length,8)},1fr);gap:7px;margin-top:10px">${A.map((d,i)=>`<span style="display:flex;flex-direction:column;justify-content:flex-end;text-align:center"><i style="display:block;height:${amt(d)/mx*80}%;border-radius:4px 4px 0 0;background:${d===R.day?'var(--ok)':'#3a4968'}"></i><span class="s" style="${d===R.day?'color:var(--ok);font-weight:800':''}">${+d.slice(8)}</span></span>`).join('')}</span></button>
<div class="c" style="border:3px solid ${ask?'var(--warn)':'var(--line)'};padding:22px 26px;justify-content:space-between">${ask?`<div class="hd"><span class="warn" style="font-size:24px">정해 주실 일 ${asks.length}건</span></div><div style="font-size:31px;font-weight:900;line-height:1.25">${esc(ask.val.q)}</div><div style="font-size:20px;display:grid;gap:8px"><span><span class="mute">까닭</span>&nbsp; ${esc(ask.val.why||'적지 않음')}</span><span><span class="mute">비용</span>&nbsp; ${esc(ask.val.cost||'아직 모름')}</span></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px"><button class="btn g" style="min-height:64px;font-size:22px" data-a="ans" data-v="${ask.id}" data-r="하기">하기</button><button class="btn" style="min-height:64px;font-size:22px" data-a="ans" data-v="${ask.id}" data-r="더 보고 정하기">더 보고 정하기</button></div>`:`<span style="font-size:24px">정해 주실 일</span><div class="n mute" style="font-size:48px">없습니다</div><span class="s" style="font-size:18px">${REC?'실장이 올리면 여기에 나옵니다':'실장이 일을 올리는 기능은 아직 준비 전입니다'}</span>`}</div>
<button class="c" data-a="mon" style="padding:20px 28px;display:grid;grid-template-columns:270px 1fr;gap:20px"><span style="display:flex;flex-direction:column;justify-content:space-between"><span style="font-size:24px">이번 달</span>${num(man(mt),'만 원','',66)}<span style="font-size:20px">${q==null?'':Math.abs(q)<3?'지난달과 거의 같습니다':`지난달보다 ${Math.abs(Math.round(q))}% ${q>0?'많습니다':'적습니다'}`}<br><span class="mute">${q==null?'':`둘 다 일한 날 ${n}일까지`}</span></span></span>
<svg viewBox="0 0 640 240" style="width:100%;height:100%" role="img" aria-label="이번 달과 지난달 쌓인 금액"><line x1="6" x2="566" y1="206" y2="206" stroke="#3a4968"/><polyline points="${pt(cb.slice(0,Math.max(A.length,2)))}" fill="none" stroke="#8391ad" stroke-width="4" stroke-dasharray="9 7"/><polyline points="${pt(ca)}" fill="none" stroke="#34d399" stroke-width="6" stroke-linejoin="round"/>${ca.length?`<circle cx="${(ca.length-1)*560/N+6}" cy="${206-ca[ca.length-1]/my*186}" r="8" fill="#34d399"/>`:''}<g font-size="17" font-weight="700"><text x="${Math.min((ca.length-1)*560/N+18,590)}" y="${206-(ca[ca.length-1]||0)/my*186+6}" fill="#34d399">${+mo.slice(5)}월</text>${n>4?`<text x="${(n>>1)*560/N}" y="${206-cb[n>>1]/my*186+36}" fill="#a7b4c8">${+pm.slice(5)}월</text>`:''}<text x="6" y="230" fill="#a7b4c8">첫날</text><text x="566" y="230" fill="#a7b4c8" text-anchor="end">${A.length}일째</text></g></svg></button>
<button class="c" data-a="big" style="padding:20px 26px;gap:6px">${bigK?`<span style="font-size:24px">가장 큰 거래처 · ${esc(co(bigK[2]))}</span><span style="font-size:20px" class="${wd1<0?'warn':'ok'}">${!same?'<span class="mute">쉬는 날이 있어 지난주와 바로 견주기 어렵습니다</span>':`${wd1<0?'▼':'▲'} 지난주 같은 요일까지보다 ${man(Math.abs(wd1))}만 ${wd1<0?'적습니다':'많습니다'}`}</span>
<span style="display:grid;grid-template-columns:repeat(4,1fr);gap:18px;flex:1;min-height:0">${wk.map(([a,v],i)=>`<span style="display:flex;flex-direction:column;justify-content:flex-end;text-align:center"><b class="n" style="font-size:${i==3?36:26}px;margin-bottom:6px">${man(v)}</b><i style="display:block;height:${v/wm*48}%;border-radius:6px 6px 0 0;background:${i==3?'var(--acc)':'#3a4968'}"></i><span class="s" style="margin-top:4px">${a}</span></span>`).join('')}</span><span class="s">만 원 · 주마다 월요일부터 ${wd(R.day)}요일까지</span>`:''}</button></div>`;}
/* 운영자 */
const bi=(k,e)=>`<span class="kr">${k}</span> <span class="en">${e}</span>`;
const WHY=[['칼·롤 바꿈','Change knife'],['코일 기다림','No coil yet'],['장비 고장','Machine problem'],['사람이 필요함','Need a person']],HELP=[['사람 불러 주세요','Call a person'],['장비 고장','Machine problem'],['코일이 필요함','Need a coil'],['일을 모르겠음','Not sure what to do']];
const cutEn=s=>s.replace(/나머지/g,'rest').replace(/한번\s*감음/g,'wind 1 time').replace(/두번\s*감음|2번\s*감음/g,'wind 2 times').replace(/두번/g,'2 times').replace(/로스/g,'loss').replace(/[가-힣]+/g,'').replace(/\s+/g,' ').trim();
const TR=/나머지|한번\s*감음|두번\s*감음|2번\s*감음|두번|로스|장|톤/g,koLeft=s=>/[가-힣]/.test(s.replace(TR,''));
function vOp(){const o=lineNow(S.line),l=o.l,st=o.st,eng=S.lang==='eng',bad=(S.line==='s2'&&R.s2err)||(S.line==='lv'&&R.lverr),wait=!bad&&(S.line==='s2'?!R.s2last:S.line==='lv'?!R.lvlast:false),col=bad||wait?'#64748b':st==='run'?'var(--ok)':st==='stop'?'#ff8a5c':'#64748b';
  const [k,e,i]=bad?['장비 값 못 읽음','NO SIGNAL','!']:wait?['읽는 중','LOADING','…']:st==='run'?['작업 중','RUNNING','▶']:st==='stop'?['멈춤','STOPPED','■']:S.line==='s1'?['시작 기록 없음','NOT STARTED','–']:['꺼져 있음','OFF','–'];
  const lt=o.last&&String(o.last).replace(' ','T'),lt2=lt?(lt.slice(0,10)===today()?'':md(lt.slice(0,10))+' ')+lt.slice(11,16):'',lte=lt?(lt.slice(0,10)===today()?'':lt.slice(5,10)+' ')+lt.slice(11,16):'';
  const sub=st==='run'?(S.line==='s1'?[`시작 누른 뒤 ${o.el}분`,`${o.el} min since start`]:['장비가 움직임','Moving']):st==='stop'?(o.stop?[`${o.stop}분째`,`${o.stop} min`]:['','']):lt2?[`마지막 기록 ${lt2}`,`Last ${lte}`]:['',''];
  const c=o.cur,rule=c&&c.process_rule||'',u=o.unit?[o.unit,' sheets']:[' m',' m'];
  const cnt=(n,a,b,cl)=>`<span style="display:flex;align-items:center;gap:12px"><span class="n" style="font-size:48px;color:${cl}">${n}</span><span>${bi(a,b)}</span></span>`,CN=[cnt(o.next.length,'기다림','Waiting','#fbbf24'),cnt(o.done,'끝남','Done','#34d399')];if(S.line==='s2')CN.reverse();
  return `<div class="top"><div style="font-size:36px;font-weight:900">${bi(l.n,l.e)}</div><span class="tag ex">${R.live||''} 기준</span><button class="btn" data-a="lang" style="font-size:19px">${{both:'한국어 + English',ko:'한국어',eng:'English'}[S.lang]}</button></div>
<div class="body" style="grid-template-columns:1fr 380px;gap:14px"><div style="display:grid;grid-template-rows:auto 1fr auto;gap:14px;min-height:0">
<div class="st" style="background:${col}"><span class="n" style="font-size:${k.length>5?56:76}px">${i} <span class="kr">${k}</span></span><span class="en">${e}</span><span style="margin-left:auto;text-align:right;font-size:32px;font-weight:900"><span class="kr">${sub[0]}</span> <span class="en" style="font-size:26px">${sub[1]}</span></span></div>
<div class="g" style="grid-template-columns:1.25fr 1fr;gap:14px"><div class="c" style="justify-content:space-between;padding:16px 22px"><div class="hd"><span>${bi('이 코일','This coil')}</span><b style="font-size:28px" class="ell">${c&&c.company_name?esc(co(c.company_name)):''}</b></div>
${c?`<div class="n ell" style="font-size:50px">${esc(c.product_name)}</div><div><span class="warn n" style="font-size:42px">${thkT(c.specification)}</span><div class="kr" style="font-size:${rule.length>60?19:26}px;font-weight:900">${esc(rule)}</div>${koLeft(rule)?`<div style="font-size:${eng?22:16}px" class="${eng?'':'mute en'}">${eng?esc(rule)+'<br>':''}<span class="warn">Note is in Korean. Ask a person.</span></div>`:`<div class="en" style="${rule.length>60?'font-size:16px':''}">${esc(cutEn(rule))}</div>`}</div>
<div>${S.line==='s1'?`<div class="hd" style="align-items:flex-end;margin-bottom:6px"><span class="n" style="font-size:46px">${o.el}${eng?' min':'분'}</span><span style="font-size:25px">${o.usual?(eng?`usual ${o.usual} min`:`보통 ${o.usual}분`):(eng?'no past record':'비교할 기록 적음')}</span></div>${o.usual?bar(o.p,'#7d8ba1',22):''}`
:o.len!=null?`<div class="hd" style="align-items:flex-end;margin-bottom:6px"><span class="n" style="font-size:46px">${o.p!=null?Math.round(o.p)+'<u>%</u>':''}</span><span style="font-size:25px">${W(o.len)}${eng?u[1]:u[0]}${o.est?` / ${eng?'about ':'약 '}${W(o.est)}${eng?u[1]:u[0]}`:''}</span></div>${o.p!=null?bar(o.p,'var(--acc)',22):''}`:''}</div>`:`<div class="n mute" style="font-size:44px">${eng?'No coil now':'지금 하는 코일 없음'}</div><span></span>`}</div>
${st==='stop'&&REC?`<div class="c" style="padding:16px 22px"><span>${bi('왜 멈췄나요?','Why stopped?')}</span><div class="pick" style="gap:10px;flex:1;margin-top:10px">${WHY.map(x=>`<button data-a="why" data-v="${x[0]}" data-r="${x[1]}" style="min-height:0;font-size:24px;line-height:1.2"><span class="kr">${x[0]}</span><br><span class="en">${x[1]}</span></button>`).join('')}</div></div>`
:`<div class="c" style="justify-content:space-between;padding:16px 22px"><span>${bi('평소보다','Speed')}</span>${o.sp?`<div><div class="n ${o.sp.up>0?'ok':o.sp.up<0?'warn':''}" style="font-size:52px">${o.sp.up>0?'▲ ':o.sp.up<0?'▼ ':''}<span class="kr">${o.sp.k}</span></div><div class="en" style="font-size:30px">${o.sp.e}</div></div><span class="s" style="font-size:20px">${eng?o.sp.de:o.sp.d}</span>`:S.line==='s1'&&o.usual?`<div class="n" style="font-size:46px">${o.el<=o.usual*1.15?bi('보통 시간 안','<br>ON TIME'):`<span class="warn">${bi('오래 걸림','<br>LONG')}</span>`}</div><span class="s" style="font-size:19px">${eng?'No machine signal, time only':'장비 신호가 없어 시간으로 봅니다'}</span>`:`<div class="n mute" style="font-size:60px">–</div><span class="s" style="font-size:19px">${st==='run'?(S.line==='lv'?(eng?'Not measured yet':'레벨링 빠르기는 아직 견주지 않습니다'):(eng?'Not enough data yet':'견줄 기록이 아직 적습니다')):(eng?'Not running now':'움직일 때 견줍니다')}</span>`}</div>`}</div>
<div class="c" style="padding:8px 14px 14px;gap:6px"><div class="hd" style="padding:0 8px">${CN[0]}<span class="mute" style="font-size:18px">${eng?'Today':'오늘 코일'}</span>${CN[1]}</div><div class="line" style="height:142px;background-size:100% auto;background-image:url(ohsung-roles/${S.line}.jpg)"></div></div></div>
<div class="col" style="gap:14px"><div class="c f1" style="gap:9px;padding:16px 18px"><div class="hd"><span>${bi('다음 코일','Next coils')}</span></div>${o.next.slice(0,4).map((x,i)=>`<div style="background:var(--card2);border-radius:12px;padding:8px 14px;flex:1;max-height:112px;display:flex;flex-direction:column;justify-content:center"><b class="ell" style="font-size:23px;font-weight:900">${esc(x.product_name)}</b><span class="ell" style="font-size:18px"><span class="mute">${esc(co(x.company_name))}</span> · <span class="warn">${thkT(x.specification)}</span> · ${(+x.used_weight/1000).toFixed(1)} t</span></div>`).join('')||`<span class="mute" style="font-size:21px">${eng?'No coil waiting':'기다리는 코일이 없습니다'}</span>`}${o.next.length>4?`<button class="row acc" data-a="nexts" style="justify-content:center;font-size:19px">${eng?`${o.next.length-4} more`:`나머지 ${o.next.length-4}개 보기`}</button>`:''}</div>
<button class="big" data-a="ng" style="background:#e11d48">× ${bi('불량','Defect')}</button>${REC?`<button class="big" data-a="help" style="background:#1d4ed8">? ${bi('도움','Help')}</button>`:`<div class="big" style="background:#1c2740;color:#a7b4c8;font-size:26px;flex-direction:column;gap:2px"><span>${bi('도움','Help')}</span><span style="font-size:17px">${eng?'Not ready yet':'저장할 곳 준비 전'}</span></div>`}</div></div>`;}

/* ===== 자세히 창 ===== */
const X='<button class="btn" data-a="x">닫기</button>',kv=a=>`<dl class="kv">${a.map(([k,v])=>`<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
let back=null;
function sheet(t,h,cls){const s=$('#sh');if(!s)return;back=back||document.activeElement;s.className='on '+(cls||'');s.innerHTML=`<div role="dialog" aria-modal="true"><div style="font-size:1.5em;font-weight:900">${t}</div>${h}</div>`;const f=s.querySelector('input,textarea,button');f&&f.focus({preventScroll:true});}
const close=()=>{const s=$('#sh');if(s){s.className='';s.innerHTML='';}back=null;};
const jobRow=x=>`<div class="hd" style="align-items:flex-start;border-top:1px solid var(--line);padding:7px 0"><span class="f1"><b>${esc(x.coil||(x.slip?'작업지시서 없는 실적':'번호 없음'))}</b> <span class="mute">${esc(x.spec?thkT(x.spec):'')}</span><br><span class="s">${esc(co(x.co))}${x.rule?' · '+esc(x.rule):''}${x.carried&&x.st!=='done'?' · '+md(x.since)+'부터':''}</span></span><b style="white-space:nowrap">${x.kg==null?'':ton(x.kg)}</b></div>`;
const coilRow=(a,b,c)=>`<div class="hd" style="border-top:1px solid var(--line);padding:7px 0"><b class="f1 ell">${esc(a)}</b><span class="mute">${esc(b)}</span><b style="white-space:nowrap">${c}</b></div>`;
const T2=(k,e)=>S.lang==='eng'?e:S.lang==='ko'?k:`${k} <span class="mute" style="font-size:.75em">${e}</span>`,OX=()=>`<div style="display:flex"><button class="btn" data-a="x">${T2('닫기','Close')}</button></div>`;
const cur=()=>customers().find(x=>x.k===S.cust)||customers()[0];
const pend={};
const act={
 x:close,undo:()=>{const f=undoFn;S.toast=null;undoFn=null;draw();f&&f();},
 kpi:v=>{const c=R.calc;if(v==='new'){const s=c.sum(c.orders);sheet(`새 발주 ${s.n}건`,[...group(c.orders,x=>co(x.co))].sort((a,b)=>b[1].length-a[1].length).map(([n,a])=>`<div><b class="acc">${esc(n)} ${a.length}건 · ${ton(sum(a,x=>x.kg))}</b>${a.map(jobRow).join('')}</div>`).join('')+'<p class="s">전날 못 끝내 번호만 새로 나온 지시는 새 발주로 세지 않았습니다.</p>'+X);}
   else{const a=c.work.filter(w=>v==='done'?w.st==='done':w.st!=='done');sheet(`${v==='done'?'끝낸 일':'남은 일'} ${a.length}건`,LINES.map(l=>{const b=a.filter(x=>x.line===l.wt);return b.length?`<div><b class="acc">${l.n} ${b.length}건</b>${b.map(jobRow).join('')}</div>`:'';}).join('')+X);}},
 line:v=>{const l=lineSum().find(x=>x.k===v),w=R.calc.work.filter(x=>x.line===l.wt);sheet(l.n,`<div class="hd"><span>끝남 ${l.d}건 · 남음 ${l.w+l.run}건</span><a class="btn p" target="_blank" rel="noopener" href="https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/${{s1:'slitter1-line',s2:'slitter2-line',lv:'leveling-line'}[v]}">라인 화면 열기</a></div>${['run','wait','done'].map(s=>{const a=w.filter(x=>x.st===s);return a.length?`<div><b class="acc">${{run:'하는 중',wait:'남음',done:'끝남'}[s]} ${a.length}건</b>${a.map(jobRow).join('')}</div>`:'';}).join('')}`+X);},
 abn:(v,r)=>{const x=anomalies().find(y=>y.id===v);save('abn',v,{r,t:x&&x.t},r+' · 적었습니다');},
 abns:()=>sheet('확인한 것',recs('abn').slice(-12).reverse().map(x=>`<div class="hd"><span class="f1">${esc(x.val.t||x.key)}<br><span class="s">${md(x.day)} · ${esc(x.val.r)}</span></span><button class="btn" data-a="del" data-v="${x.id}">되돌리기</button></div>`).join('')+X),
 del:v=>{close();undo(+v);},
 crew:v=>{const l=LINES.find(x=>x.k===v),a=recs('crew').filter(x=>x.key===v),p=a[a.length-1],nm=[...new Set(recs('crew').flatMap(x=>String(x.val.names).split(/[,，]\s*/)).map(s=>s.trim()).filter(Boolean))];
   sheet(l.n+' · 오늘 누가 하나요?',`<label class="s" for="cn">이름을 쉼표로 나눠 적어 주세요${p&&p.day!==today()?` (${md(p.day)} 것을 미리 넣었습니다)`:''}</label><input id="cn" class="in" value="${esc(p?p.val.names:'')}">${nm.length?`<div style="display:flex;gap:8px;flex-wrap:wrap">${nm.map(n=>`<button class="btn" data-a="cadd" data-v="${esc(n)}">${esc(n)}</button>`).join('')}</div>`:''}<div style="display:flex;gap:8px"><button class="btn g" data-a="csave" data-v="${v}">적기</button>${X}</div>`);},
 cadd:v=>{const i=$('#cn'),a=i.value.split(/[,，]\s*/).map(s=>s.trim()).filter(Boolean),k=a.indexOf(v);k<0?a.push(v):a.splice(k,1);i.value=a.join(', ');},
 csave:v=>{const n=$('#cn').value.trim();if(n)save('crew',v,{names:n});else $('#cn').focus();},
 ask:()=>sheet('대표께 여쭐 일',`<label class="s" for="aq">무엇을 정해야 하나요?</label><input id="aq" class="in" maxlength="60"><label class="s" for="aw">까닭</label><input id="aw" class="in" maxlength="80"><label class="s" for="ac">비용 (모르면 비워 두세요)</label><input id="ac" class="in" maxlength="40"><div style="display:flex;gap:8px"><button class="btn g" data-a="asave">올리기</button>${X}</div>`),
 asave:()=>{const q=$('#aq').value.trim();if(q)save('ask','ceo',{q,why:$('#aw').value.trim(),cost:$('#ac').value.trim()},'대표 화면에 올렸습니다');else $('#aq').focus();},
 ans:(v,r)=>{const a=recs('ask').find(x=>String(x.id)===v);sheet('이대로 정할까요?',`<p>${esc(a.val.q)}</p><div class="n ok" style="font-size:34px">${r}</div><div style="display:flex;gap:8px"><button class="btn g" data-a="ans2" data-v="${v}" data-r="${r}">네</button>${X}</div>`);},
 ans2:(v,r)=>save('answer',v,{r},'정했습니다'),
 cust:v=>{S.cust=v;close();draw();},
 pick:()=>{sheet('고객 찾기','<input id="cq" class="in" placeholder="고객 이름" aria-label="고객 이름" autocomplete="off"><div id="cl" class="g" style="gap:8px;grid-template-columns:1fr 1fr;max-height:420px;overflow:auto"></div>'+X);act._f('');},
 _f:q=>{const a=customers().filter(c=>c.n.toLowerCase().includes(q.trim().toLowerCase()));$('#cl').innerHTML=a.map(c=>`<button class="btn" data-a="cust" data-v="${esc(c.k)}">${esc(c.n)}</button>`).join('')||'<span class="s">그런 고객이 없습니다</span>';},
 calls:()=>{const dn=new Set(recs('call',today()).map(x=>x.key));sheet('연락할 고객',customers().filter(c=>c.call&&!dn.has(c.k)).sort((a,b)=>b.call.p-a.call.p).map(c=>`<button class="row sp" data-a="cust" data-v="${esc(c.k)}" style="background:var(--card2)"><b>${esc(c.n)}</b><span class="s">${c.call.w}</span></button>`).join('')+X);},
 called:v=>save('call',v,{},'연락 끝으로 옮겼습니다'),
 memo:()=>{const c=cur(),a=recs('memo').filter(x=>x.key===c.k).slice(-4).reverse();sheet(esc(c.n)+' · 통화 내용',`<textarea id="mm" class="in" rows="3" aria-label="통화 내용"></textarea><div style="display:flex;gap:8px"><button class="btn g" data-a="msave">남기기</button>${X}</div>${a.map(x=>`<div style="border-top:1px solid var(--line);padding-top:8px"><span class="s">${md(x.day)} ${esc(x.by_name||'')}</span><br>${esc(x.val.t)}</div>`).join('')}`);},
 msave:()=>{const t=$('#mm').value.trim();if(t)save('memo',cur().k,{t});else $('#mm').focus();},
 queue:()=>{const c=cur();sheet(esc(c.n)+' · 남은 일',LINES.map(l=>{const b=c.work.filter(x=>x.line===l.wt&&x.st!=='done');return b.length?`<div><b class="acc">${l.n} ${b.length}건</b>${b.map(jobRow).join('')}</div>`:'';}).join('')+'<p class="s">지시 번호 차례입니다. 실제 하는 차례는 현장에서 바뀔 수 있습니다.</p>'+X);},
 tile:v=>{const c=cur(),I=INB.get(c.k);const h={st:['재고',()=>[...c.inv].sort((a,b)=>a.received_date<b.received_date?-1:1).map(x=>coilRow(x.product_name,thkT(x.spec)+' · '+(x.received_date?md(x.received_date)+(x.received_date.slice(0,4)!==R.T.slice(0,4)?`(${x.received_date.slice(0,4)})`:''):''),ton(+x.remaining_weight))).join('')],in:['입고',()=>Array.isArray(I)?I.map(x=>coilRow(x.k,x.d,x.n+'코일')).join('')+'<p class="s">다른 회사 이름으로 들어온 코일은 지금 재고와 작업에 있는 코일 번호로 찾았습니다.</p>':''],or:['발주',()=>c.ord.map(jobRow).join('')],un:['못 나간 코일',()=>[...c.uns].sort((a,b)=>a.production_date<b.production_date?-1:1).map(x=>coilRow(x.product_name,'작업 '+md(x.production_date)+' · '+gap(x.production_date,R.T)+'일째',ton(+x.original_weight))).join('')],mo:['금액',()=>S.money?coilRow('이번 달 가공 금액','',man(c.m)+'만 원'):'금액은 가려져 있습니다']}[v];sheet(esc(c.n)+' · '+h[0],(h[1]()||'<p>없습니다.</p>')+X);},
 day:()=>{const c=R.calc;sheet(md(R.day)+' 가공 금액',kv(LINES.map(l=>{const a=R.slips.filter(s=>s.slip_date===R.day&&s.work_type===l.wt&&+s.amount<=DAY_CAP);return [l.n,`${a.length}건 · ${man(sum(a,s=>s.amount))}만 원`];}))+'<p class="s">이익이 아니라 그린ERP 생산일계표의 가공 금액입니다.</p>'+X);},
 mon:()=>{const g=group(R.slips.filter(s=>+s.amount<=DAY_CAP),s=>s.slip_date.slice(0,7)),k=[...g.keys()].sort().slice(-3).reverse();sheet('달마다 가공 금액',kv(k.map((m,i)=>[+m.slice(5)+'월'+(i===k.length-1&&k.length>2?' (일부)':''),`${man(sum(g.get(m),s=>s.amount))}만 원 · ${new Set(g.get(m).map(s=>s.slip_date)).size}일`]))+X);},
 big:()=>{const a=[...group(R.slips.filter(s=>s.slip_date.slice(0,7)===R.day.slice(0,7)&&+s.amount<=DAY_CAP),s=>s.company_code)].map(([,b])=>[esc(co(b[0].company_name)),man(sum(b,s=>s.amount))+'만 원',sum(b,s=>s.amount)]).sort((x,y)=>y[2]-x[2]).slice(0,8);sheet('이번 달 큰 거래처',kv(a)+X);},
 nexts:()=>sheet(T2('다음 코일','Next coils'),lineNow(S.line).next.map(x=>coilRow(x.product_name,co(x.company_name)+' · '+thkT(x.specification),(+x.used_weight/1000).toFixed(1)+' t')).join('')+OX(),'opsh'),
 lang:()=>{S.lang={both:'ko',ko:'eng',eng:'both'}[S.lang];pref();draw();},
 ng:()=>{const c=lineNow(S.line).cur;sheet(T2('불량 작업 내용','Defect: this coil'),(c?`<div class="n warn" style="font-size:56px">${esc(c.product_name)}</div><div style="font-size:27px">${esc(co(c.company_name))} · ${thkT(c.specification)}<br>${esc(S.lang==='eng'&&!koLeft(c.process_rule||'')?cutEn(c.process_rule||''):c.process_rule||'')}</div>`:`<p>${T2('지금 하는 코일이 없습니다','No coil now')}</p>`)+`<div style="display:flex;gap:12px"><a class="btn g" style="flex:1.7" target="_blank" rel="noopener" href="${REG[S.line]}"><span>${T2('불량 등록 열기','Defect page')}</span></a><button class="btn" data-a="x">${T2('닫기','Close')}</button></div>`,'opsh');},
 help:()=>sheet(T2('무엇을 도와드릴까요?','What do you need?'),`<div class="pick">${HELP.map(x=>`<button data-a="chk" data-v="${x[0]}" data-r="${x[1]}">${T2(...x)}</button>`).join('')}</div>`+OX(),'opsh'),
 why:(v,r)=>act.chk(v,r,'stop'),
 chk:(v,r,kind)=>{const c=lineNow(S.line).cur;pend.k=kind==='stop'?'stop':'help';pend.v={t:v,coil:c&&c.product_name||null};sheet(T2('이대로 보낼까요?','Send this?'),`<div class="n" style="font-size:46px">${T2(v,r)}</div><div style="display:flex;gap:12px"><button class="btn g" data-a="send">${T2('보내기','Send')}</button><button class="btn" data-a="x">${T2('취소','Cancel')}</button></div>`,'opsh');},
 send:()=>save(pend.k,S.line,pend.v,T2('적었습니다','Saved'))
};
/* ===== 틀 ===== */
const isAdmin=()=>window.STAFF&&window.STAFF.role==='admin'||window.STAFF&&window.STAFF.role==='test';
const seg=(id,arr,c)=>`<div class="seg">${arr.map(([v,t])=>`<button data-o="${id}" data-v="${v}" aria-pressed="${v==c}">${t}</button>`).join('')}</div>`;
let held=false;
function draw(force){
  const s0=$('#sh');if(!force&&s0&&s0.classList.contains('on')){held=true;return;} held=false; // 창이 열려 있으면 닫은 뒤 다시 그림
  const r=S.role;$('#roles').innerHTML=isAdmin()?Object.entries(ROLES).map(([k,v])=>`<button data-r="${k}" aria-pressed="${k==r}">${v}</button>`).join(''):`<button aria-pressed="true">${ROLES[r]}</button>`;
  $('#opt').innerHTML=(r==='operator'?seg('line',LINES.map(l=>[l.k,l.n]),S.line):r==='sales'&&isAdmin()?seg('money',[['1','금액 보임'],['0','금액 가림']],S.money?'1':'0'):'')+(ERR&&R.calc?`<span class="tag y">${esc(ERR)} · ${R.at} 자료</span>`:'');
  const st=$('#stage'),w=st.clientWidth,h=st.clientHeight,m=w<700?0:10,dh=900,dw=Math.max(1440,Math.min(2000,Math.round(dh*(w-2*m)/(h-2*m)))),k=Math.min((w-m*2)/dw,(h-m*2)/dh),d=$('#dev');
  d.style.cssText=`width:${dw}px;height:${dh}px;transform:translate(${(w-dw*k)/2}px,${(h-dh*k)/2}px) scale(${k})`;d.className='pad '+(r==='operator'?'op '+S.lang:'');
  let html;if(!R.calc)html=`<div class="load">${ERR?esc(ERR)+'<br><button class="btn p" data-a="retry" style="margin-top:16px">다시 읽기</button>':'자료를 읽고 있습니다'}</div>`;
  else try{html={me:vMe,sales:vSales,ceo:vCeo,operator:vOp}[r]();}catch(e){console.error(e);html='<div class="load">화면을 그리지 못했습니다. 새로 고쳐 주세요.</div>';}
  d.innerHTML=html+(S.toast?`<div id="toast" role="status">${S.toast}${undoFn?'<button class="btn" data-a="undo">되돌리기</button>':'<span></span>'}</div>`:'')+'<div id="sh"></div>';
}
act.retry=()=>{ERR='';draw();refresh(true);};
let lastErp=0,lastFloor=0,again=false;
async function refresh(all){if(busy){again=true;return;}busy=true;
  try{if(all||!R.calc||Date.now()-lastErp>3e5||R.T!==today()){await loadERP();lastErp=lastFloor=Date.now();await loadRec();draw();}
    else if(Date.now()-lastFloor>6e4){const [f]=await Promise.all([get(FQ(R.T)),loadRec()]);R.floor=f;lastFloor=Date.now();}await loadPLC();R.live=hhmm();ERR='';sessionStorage.removeItem('rp-re');}
  catch(e){ERR=/fetch|abort/i.test(e.message)?'인터넷 연결을 확인해 주세요':e.message;}
  busy=false;draw();if(again){again=false;refresh();}}
document.addEventListener('click',e=>{if(e.target.id==='sh'){close();if(held)draw();return;}const b=e.target.closest('button');if(!b)return;const x=b.dataset;
  if(x.r&&!x.a){S.role=x.r;history.replaceState(null,'','#'+x.r);draw();refresh();return;}
  if(x.o){S[x.o]=x.o==='money'?x.v==='1':x.v;if(x.o==='line'){pref();}draw();if(x.o==='line')refresh();return;}
  if(x.a&&act[x.a]){act[x.a](x.v,x.r);const s=$('#sh');if(held&&s&&!s.classList.contains('on'))draw();}});
document.addEventListener('input',e=>{if(e.target.id==='cq')act._f(e.target.value);});
document.addEventListener('keydown',e=>{const s=$('#sh');if(!s||!s.classList.contains('on'))return;if(e.key==='Escape'){close();if(held)draw();}
  if(e.key==='Tab'){const f=[...s.querySelectorAll('button,a,input,textarea')];if(!f.length)return;const i=f.indexOf(document.activeElement);if(e.shiftKey&&i<=0){e.preventDefault();f[f.length-1].focus();}else if(!e.shiftKey&&i===f.length-1){e.preventDefault();f[0].focus();}}});
const route=()=>{const h=location.hash.slice(1);if(ROLES[h])S.role=h;};
addEventListener('hashchange',()=>{route();draw();refresh();});addEventListener('resize',()=>draw());
window.STAFF_READY.then(()=>{route();draw();refresh(true);let n=0;setInterval(()=>{if(!document.hidden&&(S.role==='operator'||++n%3===0))refresh();},1e4);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});});
})();
