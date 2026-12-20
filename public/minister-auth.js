/* 오성철강 장관 시연 화면 공통 직원 로그인 (ERP 2.0 과 같은 계정 · 같은 로그인 상태 공유)
   - ERP 2.0(같은 주소)에 이미 로그인돼 있으면 바로 통과
   - 아니면 화면 위에 로그인 창 → Supabase 인증 → staff_users 에 등록된 직원만 통과
   - 통과하면 window.STAFF 설정 후 'staff-ready' 이벤트. 화면은 그때 금액·실제 고객사 이름·AI 불량 판정을 보여 줌
   주의: 화면 접근만 막습니다. 데이터 함수 자체의 공개 여부는 서버 쪽에서 따로 막아야 합니다. */
(function(){
  const URL_='https://mnlnbwcbgfgftdgawanh.supabase.co';
  const KEY='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1ubG5id2NiZ2ZnZnRkZ2F3YW5oIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk0NTYxMDQsImV4cCI6MjA4NTAzMjEwNH0.-tS-m6hezjEclG0er5yUXERisE0uE3BYVJlviJKkQAo';
  const SK='sb-mnlnbwcbgfgftdgawanh-auth-token';
  window.STAFF=null;
  const P=new URLSearchParams(location.search);
  const H=t=>Object.assign({apikey:KEY,'Content-Type':'application/json'},t?{Authorization:'Bearer '+t}:{});
  const load=()=>{try{return JSON.parse(localStorage.getItem(SK)||'null');}catch(e){return null;}};
  const save=s=>{s.expires_at=s.expires_at||Math.floor(Date.now()/1000)+(+s.expires_in||3600);localStorage.setItem(SK,JSON.stringify(s));};
  async function refresh(s){const r=await fetch(URL_+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:H(),body:JSON.stringify({refresh_token:s.refresh_token})});if(!r.ok)throw new Error('refresh');const n=await r.json();save(n);return n;}
  async function staffOf(s){const r=await fetch(URL_+'/rest/v1/staff_users?select=name,role,is_active&id=eq.'+encodeURIComponent(s.user.id),{headers:H(s.access_token)});if(!r.ok)return null;const a=await r.json();return a[0]&&a[0].is_active!==false?a[0]:null;}
  async function check(){let s=load();if(!s||!s.access_token)return null;
    if(!s.expires_at||s.expires_at*1000<Date.now()+60e3){try{s=await refresh(s);}catch(e){return null;}}
    if(!s.user){const r=await fetch(URL_+'/auth/v1/user',{headers:H(s.access_token)});if(!r.ok)return null;s.user=await r.json();save(s);}
    const st=await staffOf(s).catch(()=>null);return st?{name:st.name,role:st.role,email:s.user.email}:null;}
  function ready(st){window.STAFF=st;const o=document.getElementById('mlogin');if(o)o.remove();badge();window.dispatchEvent(new CustomEvent('staff-ready',{detail:st}));}
  function badge(){if(document.getElementById('mstaff'))return;const b=document.createElement('div');b.id='mstaff';
    b.style.cssText='position:fixed;right:14px;bottom:14px;z-index:99;background:rgba(15,23,42,.88);color:#e2e8f0;border:1px solid #334155;border-radius:10px;padding:6px 10px;font:700 13px Pretendard,sans-serif;display:flex;gap:8px;align-items:center';
    b.innerHTML='<span></span><button style="all:unset;cursor:pointer;color:#93c5fd">로그아웃</button>';b.querySelector('span').textContent='🔓 '+(window.STAFF&&window.STAFF.name||'직원')+' 로그인';
    b.querySelector('button').onclick=()=>{localStorage.removeItem(SK);location.reload();};document.body.appendChild(b);}
  function form(){const o=document.createElement('div');o.id='mlogin';
    o.style.cssText='position:fixed;inset:0;z-index:100;display:grid;place-items:center;background:radial-gradient(ellipse at center,#0c1424,#05090f);font-family:Pretendard,sans-serif;color:#eef3fb';
    o.innerHTML=`<form style="width:min(420px,92vw);background:#0f1a2e;border:1px solid #26344f;border-radius:18px;padding:28px 26px;box-shadow:0 20px 60px rgba(0,0,0,.5)">
      <div style="font-size:14px;font-weight:800;color:#7dd3fc;margin-bottom:6px">오성철강 스마트 공장</div>
      <div style="font-size:26px;font-weight:800;margin-bottom:6px">직원 로그인</div>
      <div style="font-size:14.5px;color:#a7b4c8;margin-bottom:18px;line-height:1.5">ERP 2.0 계정으로 로그인하면 가공 금액, 고객사 이름, AI 불량 판정까지 모두 볼 수 있습니다.</div>
      <input name="e" type="email" autocomplete="username" placeholder="이메일" required style="width:100%;box-sizing:border-box;font:700 17px Pretendard,sans-serif;padding:13px 14px;border-radius:10px;border:1px solid #334155;background:#0b1322;color:#eef3fb;margin-bottom:10px">
      <input name="p" type="password" autocomplete="current-password" placeholder="비밀번호" required style="width:100%;box-sizing:border-box;font:700 17px Pretendard,sans-serif;padding:13px 14px;border-radius:10px;border:1px solid #334155;background:#0b1322;color:#eef3fb">
      <div id="merr" style="min-height:22px;color:#fca5a5;font-size:14px;font-weight:700;margin:10px 0 6px"></div>
      <button style="width:100%;font:800 18px Pretendard,sans-serif;padding:13px;border:0;border-radius:10px;background:#2563eb;color:#fff;cursor:pointer">로그인</button>
      <div style="font-size:12.5px;color:#7d8ba1;margin-top:12px">ERP 2.0에 이미 로그인한 브라우저에서는 바로 열립니다.</div></form>`;
    const f=o.querySelector('form'),er=o.querySelector('#merr'),bt=o.querySelector('button');
    f.addEventListener('submit',async e=>{e.preventDefault();er.textContent='';bt.disabled=true;bt.textContent='확인 중…';
      try{const r=await fetch(URL_+'/auth/v1/token?grant_type=password',{method:'POST',headers:H(),body:JSON.stringify({email:f.e.value.trim(),password:f.p.value})});
        const j=await r.json();if(!r.ok)throw new Error('이메일 또는 비밀번호가 맞지 않습니다');save(j);
        const st=await staffOf(j);if(!st){localStorage.removeItem(SK);throw new Error('직원 계정이 아닙니다 (staff_users 미등록)');}
        ready({name:st.name,role:st.role,email:j.user&&j.user.email});}
      catch(x){er.textContent=x.message||'로그인하지 못했습니다';bt.disabled=false;bt.textContent='로그인';}});
    document.body.appendChild(o);setTimeout(()=>f.e.focus(),50);}
  window.STAFF_READY=new Promise(res=>window.addEventListener('staff-ready',e=>res(e.detail),{once:true}));
  function start(){if(/^(127\.0\.0\.1|localhost)$/.test(location.hostname)&&P.get('auth')==='skip'){ready({name:'테스트',role:'test'});return;} /* 내 PC 시험용 */
    check().then(st=>st?ready(st):form()).catch(()=>form());}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
