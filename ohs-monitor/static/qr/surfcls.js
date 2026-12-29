// 표면 AI 카메라 표시가 '철판 위'인지 다시 보는 규칙 — 개발 PC ohs-monitor/surfcls.py(VER 3)를 그대로 옮긴 것(2026-12-29)
// 'belt' 빈 벨트 · 'tape' 벨트에 붙은 테이프 · 'near' 손·줄자·판 가장자리·하얗게 날아간 빛 · null 고른 철판 면 위(확인 필요)
// 하얗게 날아간 곳의 흠집은 사진으로 알 수 없으므로 '흠집 없음'이라는 뜻이 아님.
const GW=64,GH=36,R0=5,R1=27,C0=16,C1=52,TAPES=[[0.235,0.385],[0.695,0.815]];
const MID=Array.from({length:20},(_,i)=>i+25);
const B64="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";
let REF=null;
async function ready(){if(REF)return;const b=Uint8Array.from(atob(B64),c=>c.charCodeAt(0));
  REF=new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());}
const ref=(r,c)=>{const i=((r-R0)*(C1-C0)+(c-C0))*3;return[REF[i]*2,REF[i+1]*2,REF[i+2]*2];};
const sum=p=>p[0]+p[1]+p[2];
const med=v=>{v=v.slice().sort((a,b)=>a-b);return v.length?v[v.length>>1]:0;};
const rng=(a,b)=>{const o=[];for(let i=a;i<b;i++)o.push(i);return o;};
function shrink(d,W,H,w,h){const fx=W/w,fy=H/h,o=new Array(w*h);for(let r=0;r<h;r++)for(let c=0;c<w;c++){let a=0,b=0,e=0,n=0;
  for(let y=Math.round(r*fy);y<Math.round((r+1)*fy);y++)for(let x=Math.round(c*fx);x<Math.round((c+1)*fx);x++){const i=(y*W+x)*4;a+=d[i];b+=d[i+1];e+=d[i+2];n++;}
  o[r*w+c]=[Math.round(a/n),Math.round(b/n),Math.round(e/n)];}return(c,r)=>o[r*w+c];}
function same(px,rows,skip){const cells=[];for(const r of rows)for(const c of MID)if(!skip.has(c)&&sum(ref(r,c))>=105)cells.push([r,c]);
  if(cells.length<12)return null;const g=med(cells.map(([r,c])=>sum(px(c,r))/sum(ref(r,c))));if(!(g>=.75&&g<=1.5))return 0;
  let ok=0;for(const[r,c]of cells){const p=px(c,r),q=ref(r,c);if([0,1,2].every(i=>Math.abs(p[i]-q[i]*g)<=14+.25*q[i]*g))ok++;}return ok/cells.length;}
function beltCol(px,rows,skip,lit=.5){let n=0,ok=0,t=0;for(const r of rows)for(const c of MID){if(skip.has(c))continue;const[a,b,d]=px(c,r);t++;if(a+b+d<60)continue;n++;if(b>=a*.97&&d>=a*.8)ok++;}return n>=Math.max(8,t*lit)?ok/n:0;}
function onBelt(px,x,y,w,h){const a=Math.trunc(y*GH),b=Math.trunc((y+h)*GH),l=Math.trunc(x*GW),t=Math.trunc((x+w)*GW);
  const rows=rng(Math.max(R0,a),Math.min(R1,b+1)),cols=rng(Math.max(C0,l),Math.min(C1,t+1));const X=(R,C)=>R.flatMap(r=>C.map(c=>[r,c]));
  for(let cells of[X([a-3,a-2],cols),X([b+2,b+3],cols),X(rows,[l-3,l-2]),X(rows,[t+2,t+3])]){cells=cells.filter(([r,c])=>r>=R0&&r<R1&&c>=C0&&c<C1&&sum(ref(r,c))>=45);let ok=0;
    for(const[r,c]of cells){const p=px(c,r),q=ref(r,c);if(.6*sum(q)<=sum(p)&&sum(p)<=1.7*sum(q)&&p[1]>=p[0]*.72&&p[2]>=p[0]*.6)ok++;}
    if(cells.length&&ok>=.7*cells.length)return true;}return false;}
function beside(q,xr,y,h){const a=Math.trunc(y*180),b=Math.trunc((y+h)*180),c0=Math.trunc(xr*320)+1,cols=[c0,c0+1];if(a<8||b>170)return false;
  let blob=0;for(let r=a;r<=b;r++)for(const c of cols)blob=Math.max(blob,sum(q(c,r)));
  for(const rows of[rng(a-7,a-4),rng(b+5,b+8)]){const v=rows.flatMap(r=>cols.map(c=>q(c,r))),m=[0,1,2].map(i=>med(v.map(p=>p[i]))),s=sum(m);if(!(s>=25&&s<=.6*blob&&m[1]>=m[0]*.72&&m[2]>=m[0]*.45))return false;}
  return blob>=240;}
function even(px,x,y,w,h){const x0=Math.trunc(x*320)-3,x1=Math.ceil((x+w)*320)+3,y0=Math.trunc(y*180)-3,y1=Math.ceil((y+h)*180)+3,P=[];
  for(let c=x0;c<x1;c++)P.push([c,y0]);for(let r=y0;r<y1;r++)P.push([x1,r]);for(let c=x1;c>x0;c--)P.push([c,y1]);for(let r=y1;r>y0;r--)P.push([x0,r]);
  const v=P.filter(([c,r])=>c>=0&&c<320&&r>=0&&r<180).map(([c,r])=>sum(px(c,r))),mid=med(v),lo=Math.min(...v),hi=Math.max(...v);
  if(hi>=700||hi>3*mid+100||lo<mid/3-20)return false;let mx=0;v.forEach((a,i)=>{mx=Math.max(mx,Math.abs(a-v[(i-2+v.length)%v.length]));});return mx<=.3*mid+50;}
function rails(px){return[[64,76],[262,276]].every(([a,b])=>{let n=0;for(let r=20;r<136;r++){let m=0;for(let c=a;c<b;c++)m=Math.max(m,sum(px(c,r)));if(m>250)n++;}return n>=.65*116;});}
export async function classify(img,roi,big){await ready();if(!roi)return null;
  const cv=document.createElement('canvas');cv.width=1280;cv.height=720;const g=cv.getContext('2d',{willReadFrequently:true});g.drawImage(img,0,0,1280,720);const D=g.getImageData(0,0,1280,720).data;
  const px=shrink(D,1280,720,GW,GH),q=shrink(D,1280,720,320,180),{x,y,w,h}=roi;
  const top=Math.trunc(y*GH),bot=Math.trunc(Math.min(.999,y+h)*GH),skip=new Set(rng(Math.trunc(x*GW)-1,Math.trunc((x+w)*GW)+2)),side=new Set(x<.5?rng(0,29):rng(44,GW));
  const up=rng(top-4,top).filter(r=>r>=R0&&r<R1),dn=rng(bot+1,bot+5).filter(r=>r>=R0&&r<R1),box=rng(top,bot+1).filter(r=>r>=R0&&r<R1);
  const seen=[up,box,dn].map(p=>same(px,p,skip)).filter(p=>p!=null),whole=same(px,rng(R0,R1),skip)||0;
  if(seen.length>=2&&Math.min(...seen)>=.7&&whole>=.5&&onBelt(px,x,y,w,h))return'belt';
  if(h<=.06&&TAPES.some(([a,b])=>a<=x&&x+w<=b)){const cols=rng(Math.trunc(x*GW),Math.trunc((x+w)*GW)+1);
    for(let[near,far]of[[up,dn],[dn,up]]){near=near.slice().sort((a,b)=>Math.min(Math.abs(a-top),Math.abs(a-bot))-Math.min(Math.abs(b-top),Math.abs(b-bot))).slice(0,2);
      if(near.length<2||beltCol(px,near,side)<.8||beltCol(px,far,side)>.4)continue;const row=MID.filter(c=>!side.has(c)).map(c=>sum(px(c,near[0]))).sort((a,b)=>a-b);
      if(row[Math.trunc(row.length/10)]<.15*row[row.length>>1])continue;const tp=med(near.flatMap(r=>cols.map(c=>sum(px(c,r))))),bl=med(near.flatMap(r=>MID.map(c=>sum(px(c,r)))));if(tp>=270&&tp>=1.5*bl)return'tape';}}
  if(w<=.012&&x>=.34&&x<=.385&&h>=.05&&box.length>=2&&beltCol(px,box,side,.3)>=.8){const tp=med(box.flatMap(r=>rng(17,Math.trunc(x*GW)-1).map(c=>sum(px(c,r)))));if(tp>=270&&tp>=1.5*med(box.flatMap(r=>MID.map(c=>sum(px(c,r))))))return'tape';}
  if(w<=.012&&x>=.765&&x+w<=TAPES[1][1]&&beside(q,x+w,y,h))return'tape';
  if(!even(q,x,y,w,h)||(big&&!rails(q)))return'near';
  if(big&&w<=.02&&h>=.2&&x>=.765&&x+w<=.815)return'near';
  if((same(px,[...new Set([...up,...box,...dn])].sort((a,b)=>a-b),skip)||0)>=.7&&whole>=.5&&onBelt(px,x,y,w,h))return'belt';
  return null;}
