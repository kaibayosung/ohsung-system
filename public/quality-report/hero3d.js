// 첫 화면 입체 — 실제 기록 다시 보기. 슬리터: PLC 길이·지름·장력과 AI 표시 자리 / 레벨러: 레이저로 잰 판 높이
// 1 = 100mm. 철판 = 은색, 휜 곳 = 주황·빨강(12/24 정한 색), 벨트 = 초록. 슬리터 2는 오른쪽→왼쪽, 레벨러는 왼쪽→오른쪽(실제 방향)
import * as T from 'three';
import {RoomEnvironment} from 'three/RoomEnvironment';
const STILL=matchMedia('(prefers-reduced-motion:reduce)').matches,lerp=(a,b,t)=>a+(b-a)*t,cl=(v,a,b)=>Math.min(b,Math.max(a,v)),ease=t=>t*t*(3-2*t);
const PUR=0x9a86ff,RED=0xff4a36;
function base(cv,box,span,look){
  const R=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:true,preserveDrawingBuffer:true});R.setPixelRatio(Math.min(1.75,devicePixelRatio||1));R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=1.12;R.shadowMap.enabled=true;R.shadowMap.type=T.PCFSoftShadowMap;R.localClippingEnabled=true;
  const S=new T.Scene(),cam=new T.PerspectiveCamera(22,2,1,900);S.environment=new T.PMREMGenerator(R).fromScene(new RoomEnvironment(),.03).texture;S.environmentIntensity=.62;
  const key=new T.DirectionalLight(0xfff2e2,2.6);key.position.set(-18,46,34);key.castShadow=true;Object.assign(key.shadow.camera,{left:-75,right:75,top:40,bottom:-40,near:5,far:140});key.shadow.mapSize.set(2048,1024);key.shadow.bias=-.0008;key.shadow.normalBias=.06;S.add(key);
  const rim=new T.DirectionalLight(PUR,2.4);rim.position.set(20,16,-40);S.add(rim);
  const fl=new T.Mesh(new T.PlaneGeometry(400,160),new T.ShadowMaterial({opacity:.5}));fl.rotation.x=-Math.PI/2;fl.receiveShadow=true;S.add(fl);
  const M={dark:new T.MeshStandardMaterial({color:0x2a3654,metalness:.55,roughness:.42}),body:new T.MeshStandardMaterial({color:0x44537a,metalness:.45,roughness:.45}),chrome:new T.MeshStandardMaterial({color:0xc9d2e0,metalness:1,roughness:.18}),glow:new T.MeshBasicMaterial({color:PUR}),belt:new T.MeshStandardMaterial({color:0x2f8a5c,roughness:.8})};
  const box3=(w,h,d,m,x,y,z)=>{const o=new T.Mesh(new T.BoxGeometry(w,h,d),m);o.position.set(x,y,z);o.castShadow=o.receiveShadow=true;S.add(o);return o;};
  const cyl=(r,l,m,x,y,z=0,seg=40)=>{const o=new T.Mesh(new T.CylinderGeometry(r,r,l,seg).rotateX(Math.PI/2),m);o.position.set(x,y,z);o.castShadow=o.receiveShadow=true;S.add(o);return o;};
  const spr=document.createElement('canvas');spr.width=spr.height=64;{const c=spr.getContext('2d'),g=c.createRadialGradient(32,32,0,32,32,32);g.addColorStop(0,'rgba(255,255,255,1)');g.addColorStop(.25,'rgba(255,255,255,.4)');g.addColorStop(1,'rgba(255,255,255,0)');c.fillStyle=g;c.fillRect(0,0,64,64);}
  const spT=new T.CanvasTexture(spr),halo=(x,y,z,w,h,c,o)=>{const s=new T.Sprite(new T.SpriteMaterial({map:spT,color:c,transparent:true,opacity:o,blending:T.AdditiveBlending,depthWrite:false}));s.position.set(x,y,z);s.scale.set(w,h,1);S.add(s);return s;};
  // 검사 문: 기둥 둘 + 빛나는 줄. 벨트 폭 바깥에 세움
  const gate=(x,top,zw)=>{box3(1.1,top,1.1,M.dark,x,top/2,-zw);box3(1.1,top,1.1,M.dark,x,top/2,zw);box3(1.7,1.2,zw*2+2.4,M.body,x,top,0);const m=new T.MeshBasicMaterial({color:PUR}),b=box3(.35,.3,zw*2-1,m,x,top-.75,0);b.castShadow=false;
    const sheet=new T.Mesh(new T.PlaneGeometry(zw*2-1.5,1),new T.MeshBasicMaterial({color:PUR,transparent:true,opacity:.16,side:T.DoubleSide,blending:T.AdditiveBlending,depthWrite:false}));sheet.rotation.y=Math.PI/2;S.add(sheet);const h=halo(x,top-1,0,20,9,PUR,.32);
    return{x,top,fit(y){sheet.scale.y=top-.8-y;sheet.position.set(x,(top-.8+y)/2,0);},hot(k){const c=new T.Color(PUR).lerp(new T.Color(RED),k);m.color.copy(c);sheet.material.color.copy(c);sheet.material.opacity=.14+.3*k;h.material.color.copy(c);h.material.opacity=.3+.5*k;}};};
  const V=new T.Vector3(),pr=(x,y,z)=>{V.set(x,y,z).project(cam);return[(V.x+1)/2*box.clientWidth,(1-V.y)/2*box.clientHeight];};
  const size=()=>{const w=box.clientWidth,h=box.clientHeight;if(!w||!h)return;R.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix();};
  const place=t=>{const d=span/2/(Math.tan(11*Math.PI/180)*cam.aspect),D=Math.max(d,58),a=(look.a+(STILL?0:Math.sin(t*.16)*3.2))*Math.PI/180,e=look.e*Math.PI/180,vh=2*D*Math.tan(11*Math.PI/180),cy=look.y+vh*(cam.aspect<1?.2:look.up);cam.position.set(look.x+D*Math.sin(a)*Math.cos(e),cy+D*Math.sin(e),D*Math.cos(a)*Math.cos(e));cam.lookAt(look.x,cy,0);};
  const loop=(step)=>{let last=0,on=true,play=!STILL,t=0,clock=0;const io=new IntersectionObserver(e=>on=e[0].isIntersecting);io.observe(box);const ro=new ResizeObserver(()=>{size();paint(0);});ro.observe(box);size();
    const paint=dt=>{place(clock);step(t,dt);R.render(S,cam);};
    (function f(n){if(!cv.isConnected){io.disconnect();ro.disconnect();R.dispose();return;}requestAnimationFrame(f);const dt=Math.min(.05,(n-last)/1000||0);last=n;if(!on||document.hidden)return;clock+=dt;if(play)t+=dt;if(play||clock<1)paint(play?dt:0);})(0);
    return{seek(x){t=x;paint(0);},time:()=>t,play(v){play=v==null?!play:v;return play;},get on(){return play;}};};
  return{R,S,cam,M,box3,cyl,gate,halo,pr,loop};
}
// 코일 옆면: 감긴 결. 옆 = 밝은 강판
function coilMats(){const c=document.createElement('canvas');c.width=c.height=512;const g=c.getContext('2d');g.fillStyle='#8f99ab';g.fillRect(0,0,512,512);for(let r=6;r<256;r+=1.6){const v=120+Math.random()*95|0;g.strokeStyle=`rgb(${v},${v+6},${v+16})`;g.lineWidth=1.1;g.beginPath();g.arc(256,256,r,0,7);g.stroke();}
  g.strokeStyle='rgba(255,255,255,.5)';g.lineWidth=2;for(let i=0;i<3;i++){g.beginPath();g.moveTo(256,256);const a=i*2.1;g.lineTo(256+256*Math.cos(a),256+256*Math.sin(a));g.globalAlpha=.16;g.stroke();g.globalAlpha=1;}
  const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.anisotropy=4;return[steelMat(),new T.MeshStandardMaterial({map:t,metalness:.75,roughness:.38}),new T.MeshStandardMaterial({map:t,metalness:.75,roughness:.38})];}
let ST;function steelTex(){if(ST)return ST;const c=document.createElement('canvas');c.width=256;c.height=64;const g=c.getContext('2d');g.fillStyle='#d3d9e3';g.fillRect(0,0,256,64);for(let i=0;i<230;i++){const v=Math.random();g.fillStyle=v>.5?`rgba(255,255,255,${Math.random()*.22})`:`rgba(70,84,112,${Math.random()*.2})`;g.fillRect(Math.random()*256,0,1+Math.random()*5,64);}ST=new T.CanvasTexture(c);ST.wrapS=ST.wrapT=T.RepeatWrapping;ST.colorSpace=T.SRGBColorSpace;return ST;}
const steelMat=()=>new T.MeshStandardMaterial({color:0xdfe5ee,metalness:.94,roughness:.2,side:T.DoubleSide});

/* ---------- 슬리터 ---------- */
// d: {len, rows:[[m,속도,장력,풀리는지름,감긴지름]], n:줄 수, ev:[{d,after}], onTick(state)}
export function heroS2(cv,box,d){
  const F=-1,B=base(cv,box,86,{x:-4.5,y:8.6,a:-13,e:13,up:.1}),{S,M,box3,cyl,gate}=B,W=12.2,n=cl(d.n||1,1,40),AX=8.2,YP=8.4,XU=27,XR=-27;/* 흐름 기준 좌표: 풀기 +27 → 감기 -27 */
  const U=new T.Mesh(new T.CylinderGeometry(1,1,1,72).rotateX(Math.PI/2),coilMats());U.castShadow=true;U.position.set(XU,AX,0);S.add(U);
  const sw=W/n,gap=n>1?Math.min(.32,sw*.45):0,tot=W+gap*(n-1),Z=i=>-tot/2+sw/2+i*(sw+gap),RC=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,64).rotateX(Math.PI/2),coilMats(),n);RC.castShadow=true;RC.frustumCulled=false;S.add(RC);
  for(const x of[XU,XR]){cyl(2.45,tot+2,M.dark,x,AX);box3(6.5,AX+2.6,2.4,M.body,x,(AX+2.6)/2,-tot/2-3);box3(8.5,1,6,M.dark,x,.5,-tot/2-3);cyl(1.5,1,M.chrome,x,AX,tot/2+1.2);}
  // 칼날 머리
  const XK=2,discs=[];for(const y of[YP+1.75,YP-1.75]){cyl(.62,W+4,M.chrome,XK,y);for(let i=0;i<=n;i++){const o=cyl(1.78,.12,M.chrome,XK,y,-W/2+i*sw,48);o.castShadow=false;discs.push(o);}}
  box3(6,13.6,1.5,M.body,XK,6.8,-W/2-2.4);for(const x of[-2.5,2.5]){box3(1,13.6,1.5,M.body,XK+x,6.8,W/2+2.4);box3(.16,9,.1,M.glow,XK+x,8,W/2+3.2);}box3(6,4.6,1.5,M.body,XK,2.3,W/2+2.4);for(const y of[YP+1.75,YP-1.75]){cyl(1.15,1.2,M.dark,XK,y,W/2+2.3);cyl(.6,1.8,M.chrome,XK,y,W/2+2.5);}box3(6,1.5,W+6.4,M.body,XK,13.7,0);
  const r1=cyl(.8,W+2,M.chrome,14.5,YP-.82),r2=cyl(.8,tot+1,M.chrome,-15,YP-.82);for(const x of[14.5,-15])box3(1.4,YP-1.6,tot-1,M.dark,x,(YP-1.6)/2,0);
  const g1=gate(9,16.5,W/2+2.6),g2=gate(-8.5,16.5,tot/2+2.6);
  // 띠: 풀기 → 칼날 한 장, 칼날 → 감기 n줄
  const tex=steelTex().clone();tex.needsUpdate=true;const sm=steelMat();sm.map=tex;const NP=26;
  const strip=(w,seg)=>{const g=new T.PlaneGeometry(1,w,seg,1).rotateX(-Math.PI/2),o=new T.Mesh(g,sm);o.castShadow=o.receiveShadow=true;o.frustumCulled=false;S.add(o);return o;};
  const A=strip(W,NP),Bs=Array.from({length:n},(_,i)=>{const o=strip(sw,NP);return o;});
  const bend=(o,f,zf)=>{const p=o.geometry.attributes.position,uv=o.geometry.attributes.uv;for(let i=0;i<=NP;i++){const u=i/NP,[x,y]=f(u);for(let k=0;k<2;k++){const j=k*(NP+1)+i;p.setX(j,x);p.setY(j,y);if(zf)p.setZ(j,zf(u)+(k?1:-1)*sw/2);uv.setX(j,x/34);}}p.needsUpdate=uv.needsUpdate=true;o.geometry.computeVertexNormals();};
  const topOf=(xc,r,xr)=>{const dx=Math.abs(xr-xc),q=Math.atan2(AX+r-YP,dx)*.92;return[xc+Math.sign(xr-xc)*r*Math.sin(q),AX+r*Math.cos(q)];};
  // 시간표: 전체를 15초에 지나고, AI 표시 자리마다 1.7초 머묾
  const ev=d.ev,HOLD=1.7,RUN=15,len=d.len,seg=[];{let t=0,m=0;ev.forEach((e,i)=>{const dt=(e.d-m)/len*RUN;seg.push({t0:t,t1:t+dt,a:m,b:e.d,e:-1});t+=dt;seg.push({t0:t,t1:t+HOLD,a:e.d,b:e.d,e:i});t+=HOLD;m=e.d;});seg.push({t0:t,t1:t+(len-m)/len*RUN,a:m,b:len,e:-1});}
  const END=seg[seg.length-1].t1,TOT=END+2.2;
  const at=m=>{const a=d.rows;if(!a.length)return null;let l=0,h=a.length-1;while(h-l>1){const c=(l+h)>>1;a[c][0]<=m?l=c:h=c;}return a[Math.abs(a[l][0]-m)<Math.abs(a[h][0]-m)?l:h];};
  const u0=d.u0||12,uEnd=Math.max(3.3,d.uEnd||4),rEnd=d.rEnd||12,area=(a,b,q)=>Math.sqrt(lerp(a*a,b*b,q)),X=new T.Matrix4(),mk=B.halo(0,0,0,5,5,RED,0);let ph=0,spin=0;
  const L=B.loop((t,dt)=>{t%=TOT;const s=seg.find(q=>t<q.t1)||seg[seg.length-1],k=cl((t-s.t0)/((s.t1-s.t0)||1),0,1),m=t>=END?len:lerp(s.a,s.b,k),r=at(m),q=m/len;
    const v=r?r[1]:200,mv=(t>=END?.0:s.e>=0?.16:1)*Math.max(.25,v/200);ph+=dt*mv;tex.offset.x=-ph*1.05*F;const w=-ph*4.6;spin=w;
    const ru=area(u0,uEnd,q)/2,rr=area(5.3,rEnd,q)/2;U.scale.set(ru,ru,W);U.rotation.z=-spin*6/ru*F*-1;for(let i=0;i<n;i++){X.makeRotationZ(spin*6/rr);X.scale(new T.Vector3(rr,rr,sw));X.setPosition(XR,AX,Z(i));RC.setMatrixAt(i,X);}RC.instanceMatrix.needsUpdate=true;
    discs.forEach((o,i)=>o.rotation.z=(i<=n?-1:1)*spin*3);r1.rotation.z=r2.rotation.z=spin*7;
    const a=topOf(XU,ru,14.5),b=topOf(XR,rr,-15),P=[a,[14.5,YP],[XK,YP]],Q=[[XK,YP],[-15,YP],b],go=(pt)=>u=>{const l1=Math.hypot(pt[1][0]-pt[0][0],pt[1][1]-pt[0][1]),l2=Math.hypot(pt[2][0]-pt[1][0],pt[2][1]-pt[1][1]),z=u*(l1+l2);return z<l1?[lerp(pt[0][0],pt[1][0],z/l1),lerp(pt[0][1],pt[1][1],z/l1)]:[lerp(pt[1][0],pt[2][0],(z-l1)/l2),lerp(pt[1][1],pt[2][1],(z-l1)/l2)];};
    bend(A,go(P));Bs.forEach((o,i)=>bend(o,go(Q),u=>lerp(-W/2+sw*(i+.5),Z(i),ease(cl(u*2.2,0,1)))));
    const hit=s.e>=0&&t<END?Math.sin(Math.PI*cl(k,0,1))**.45:0,E=s.e>=0?ev[s.e]:null,G=E&&E.after?g2:g1;g1.fit(YP);g2.fit(YP);g1.hot(G===g1?hit:0);g2.hot(G===g2?hit:0);
    mk.position.set(G.x,YP+.15,(E?E.z||0:0)*W*.4);mk.material.opacity=hit;mk.scale.setScalar(3+3*hit);
    d.onTick({m,row:r,ev:hit>.25?s.e:-1,at:B.pr(G.x,G.top+.6,0),q});});
  L.goto=m=>{const i=seg.findIndex(s=>s.e<0&&m>=s.a&&m<=s.b),s=seg[i<0?0:i];L.seek(lerp(s.t0,s.t1,(m-s.a)/((s.b-s.a)||1)));};L.event=i=>{const s=seg.find(q=>q.e===i);if(s)L.seek(s.t0+HOLD*.4);};L.total=TOT;return L;
}

/* ---------- 레벨러 ---------- */
// d: {plates:[{i,c}], grid(i)->높이 배열|null, nl,nw, onTick}
export function heroLv(cv,box,d){
  const B=base(cv,box,140,{x:5,y:9,a:11,e:15,up:.1}),{S,M,box3,cyl,gate,halo}=B,W=12.2,N=d.plates.length,YB=9.2,XS=-25,XG=4,XP=49,LN=cl((d.cut||3000)/100,8,34);
  const U=new T.Mesh(new T.CylinderGeometry(1,1,1,72).rotateX(Math.PI/2),coilMats());U.castShadow=true;U.position.set(-52,8.4,0);S.add(U);cyl(2.5,W+2,M.dark,-52,8.4);box3(6.5,11,2.4,M.body,-52,5.5,-W/2-2.6);box3(8.5,1,6,M.dark,-52,.5,-W/2-2.6);
  // 펴는 롤
  const rolls=[];for(let i=0;i<5;i++)rolls.push([cyl(.95,W+1.5,M.chrome,-41+i*2.2,YB-1.05),-1]);for(let i=0;i<4;i++)rolls.push([cyl(.95,W+1.5,M.chrome,-39.9+i*2.2,YB+1.05),1]);
  for(const z of[-1,1]){box3(12.5,3,1.4,M.body,-36.6,YB+3.9,z*(W/2+1.7));box3(12.5,YB-2.1,1.4,M.body,-36.6,(YB-2.1)/2,z*(W/2+1.7));for(const x of[-42.3,-30.9])box3(1.2,YB+5,1.4,M.body,x,(YB+5)/2,z*(W/2+1.7));}box3(12.5,1.2,W+4.8,M.body,-36.6,YB+5.6,0);box3(9,.3,.14,M.glow,-36.6,YB+4,W/2+2.45);
  // 전단기
  for(const z of[-1,1])box3(2.6,14,1.4,M.body,XS,7,z*(W/2+1.7));box3(2.6,2.6,W+4.8,M.body,XS,14.6,0);const blade=box3(.5,3,W+.6,M.chrome,XS,12,0);
  box3(60,.7,W+1.6,M.belt,8.5,YB-.6,0);for(const z of[-1,1]){box3(60,1.3,.5,M.dark,8.5,YB-.55,z*(W/2+1.1));for(let x=-18;x<=36;x+=13.5)box3(1,YB-1.2,1,M.dark,x,(YB-1.2)/2,z*(W/2+.6));}
  const g=gate(XG,18,W/2+2.8);
  const flat=new T.Mesh(new T.BoxGeometry(27,.12,W),steelMat());flat.position.set(-38.5,YB,0);flat.castShadow=true;S.add(flat);const slope=new T.Mesh(new T.BoxGeometry(1,.12,W),flat.material);slope.castShadow=true;S.add(slope);
  // 쌓인 판: 한 장 = 얇은 판 하나, 색 = 판정
  const TH=Math.min(.055,7.4/Math.max(1,N)),CC={flat:0xd5dbe5,slight:0xf0a63a,rise:0xe8742a,bent:0xe0402c,part:0xb4bdcd,none:0xb4bdcd},pile=new T.InstancedMesh(new T.BoxGeometry(LN,TH*.8,W),new T.MeshStandardMaterial({metalness:.55,roughness:.36}),Math.max(1,N)),X=new T.Matrix4(),C=new T.Color();
  d.plates.forEach((p,i)=>{X.makeTranslation(XP+Math.sin(i*12.9)*.07,1.1+(i+.5)*TH,Math.sin(i*7.7)*.07);pile.setMatrixAt(i,X);pile.setColorAt(i,C.set(CC[p.c]||CC.flat));});pile.castShadow=pile.receiveShadow=true;pile.frustumCulled=false;S.add(pile);
  for(let x=-12;x<=12;x+=6)box3(1,1,W+1,M.dark,XP+x,.55,0);for(const z of[-1,1])box3(1,13,1,M.dark,XP+LN/2+2,6.5,z*(W/2-1));box3(.8,.8,W,M.body,XP+LN/2+2,12.6,0);
  // 다시 볼 판: 고르게 20장쯤 + 휜 판 모두
  const step=Math.max(1,Math.round(N/18)),pick=d.plates.map((p,i)=>i).filter(i=>i%step===0||d.plates[i].c==='bent'||i===N-1),dur=pick.map(i=>d.plates[i].c==='bent'?1.9:1.05),st=[0];dur.forEach(x=>st.push(st[st.length-1]+x));const RUN=st[pick.length],TOT=RUN+2.4;
  const NX=60,NZ=30,UP=.95,SV=[.76,.8,.86],AM=[1,.55,.08],RD=[.92,.13,.06],mix=(p,q,t)=>p.map((v,i)=>lerp(v,q[i],t));
  const clip=[new T.Plane(new T.Vector3(1,0,0),-XS)];
  const mkS=()=>{const ge=new T.PlaneGeometry(LN,W,NX,NZ).rotateX(-Math.PI/2);ge.setAttribute('color',new T.BufferAttribute(new Float32Array(ge.attributes.position.count*3),3));const m=new T.Mesh(ge,new T.MeshStandardMaterial({vertexColors:true,metalness:.74,roughness:.3,side:T.DoubleSide,clippingPlanes:clip}));m.castShadow=true;m.receiveShadow=true;m.frustumCulled=false;S.add(m);return{m,k:-1,h:null};};
  const pool=[mkS(),mkS(),mkS()];
  const load=(o,pi)=>{o.k=pi;const G=d.grid?d.grid(pi):null,p=o.m.geometry.attributes.position,c=o.m.geometry.attributes.color,h=o.h=new Float32Array((NX+1)*(NZ+1)),{nl,nw}=d,ok=[];if(G)for(let r=0;r<nl;r++)if(G[r*nw]!=null)ok.push(r);
    let lo=0;for(let i=0;i<h.length;i++){const ix=i%(NX+1),iz=i/(NX+1)|0;if(ok.length){const fr=(1-ix/NX)*(nl-1),fc=iz/NZ*(nw-1),c0=fc|0,c1=Math.min(nw-1,c0+1);let a=ok[0],b=ok[ok.length-1];for(const r of ok){if(r<=fr)a=r;if(r>=fr){b=r;break;}}const f=b>a?cl((fr-a)/(b-a),0,1):0,A=r=>lerp(G[r*nw+c0],G[r*nw+c1],fc-c0);h[i]=lerp(A(a),A(b),f);}lo=Math.min(lo,h[i]);}
    for(let i=0;i<h.length;i++){const v=Math.abs(h[i]),q=v<.7?SV:v<1.1?mix(SV,AM,(v-.7)/.4):v<1.6?mix(AM,RD,(v-1.1)/.5):RD;h[i]=(h[i]-lo)*UP+.08;p.setY(i,h[i]);c.setXYZ(i,...q);}p.needsUpdate=c.needsUpdate=true;o.m.geometry.computeVertexNormals();};
  const lg=new T.BufferGeometry();lg.setAttribute('position',new T.BufferAttribute(new Float32Array((NZ+1)*6),3));{const id=[];for(let i=0;i<NZ;i++){const a=i*2;id.push(a,a+1,a+2,a+1,a+3,a+2);}lg.setIndex(id);}const lm=new T.MeshBasicMaterial({color:0xffffff,side:T.DoubleSide}),line=new T.Mesh(lg,lm);line.frustumCulled=false;S.add(line);
  const SP=46;let spin=0;
  const L=B.loop((t,dt)=>{t%=TOT;let j=0;while(j<pick.length-1&&t>=st[j+1])j++;const k=cl((t-st[j])/dur[j],0,1),fin=t>=RUN,qj=j+k;
    // j번째 판이 레이저 문에 오는 때 = 구간 가운데
    let over=null,ov=-1;pool.forEach((o,n)=>{const jj=j-1+((n-(j-1))%3+3)%3;const x=XG+(qj-jj-.5)*SP*(1);const vis=jj>=0&&jj<pick.length&&x<XP&&x>-46;o.m.visible=vis;if(!vis)return;if(o.k!==pick[jj])load(o,pick[jj]);const drop=x>XP-9?ease((x-XP+9)/9):0,py=1.1+pick[jj]*TH;o.m.position.set(Math.min(x,XP),lerp(YB-.2,py,drop*drop),0);if(Math.abs(x-XG)<LN/2){over=o;ov=jj;}});
    const done=fin?N:Math.max(0,Math.floor(j?lerp(pick[j-1],pick[j],k):pick[0]*k));pile.count=Math.max(1,done);pile.visible=done>0;
    spin+=dt*4;rolls.forEach(([o,s])=>o.rotation.z=s*spin*2);U.rotation.z=-spin*.7;const ru=Math.sqrt(lerp((d.od0||9)**2,5.6**2,done/Math.max(1,N)))/2;U.scale.set(ru,ru,W);const y0=8.4+ru*.995;slope.position.set((-52+-47)/2+-.2+.5*0-0,(y0+YB)/2,0);{const x0=-51.4,x1=-45.6,L1=Math.hypot(x1-x0,YB-y0);slope.position.x=(x0+x1)/2;slope.scale.x=L1;slope.rotation.z=Math.atan2(YB-y0,x1-x0);}
    const cutx=((qj-.5)%1);blade.position.y=12-2.2*Math.exp(-(((qj+.5+.13)%1-.5)**2)*160);
    const p=lg.attributes.position,lx=over?cl((XG-over.m.position.x)/LN+.5,0,1)*NX:0,c0=lx|0,c1=Math.min(NX,c0+1);for(let i=0;i<=NZ;i++){const y=over?over.m.position.y+lerp(over.h[i*(NX+1)+c0],over.h[i*(NX+1)+c1],lx-c0)+.07:YB-.18,z=(i/NZ-.5)*W;p.setXYZ(i*2,XG-.16,y,z);p.setXYZ(i*2+1,XG+.16,y+.02,z);}p.needsUpdate=true;
    const pl=ov>=0?d.plates[pick[ov]]:null,hot=pl&&pl.c==='bent'?1:pl&&(pl.c==='slight'||pl.c==='rise')?.4:0,e=over?1-Math.abs(over.m.position.x-XG)/(LN/2):0;g.fit(YB);g.hot(hot*cl(e*3,0,1));lm.color.set(hot?0xffd9d2:0xffffff);
    d.onTick({done,cur:ov>=0?pick[ov]:pick[Math.min(j,pick.length-1)],ev:hot===1&&e>.2?pick[ov]:-1,at:B.pr(XG,18.8,0),q:done/Math.max(1,N),fin});});
  L.goto=i=>{let b=0;pick.forEach((p,q)=>{if(Math.abs(p-i)<Math.abs(pick[b]-i))b=q;});L.seek(st[b]+dur[b]*.5);};L.total=TOT;return L;
}
