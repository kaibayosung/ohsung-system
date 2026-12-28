// 판 입체 — 레이저로 잰 높이(quality-report/lv/*.json)를 그대로 그림. 바닥 = 초록 벨트, 판 = 은색, 휜 곳 = 주황·빨강(12/24 정한 색)
import * as T from 'three';
import {OrbitControls} from '/vendor/three/OrbitControls.js';
import {RoomEnvironment} from '/vendor/three/RoomEnvironment.js';
const UP=95; // 높이 과장(값 1 → 95mm로 그림)
export function flat3d(cv,box,onDraw){
  const R=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:true,preserveDrawingBuffer:true});R.setPixelRatio(Math.min(2,devicePixelRatio||1));R.toneMapping=T.ACESFilmicToneMapping;R.shadowMap.enabled=true;R.shadowMap.type=T.PCFSoftShadowMap;
  const S=new T.Scene(),cam=new T.PerspectiveCamera(30,2,50,30000),pm=new T.PMREMGenerator(R);S.environment=pm.fromScene(new RoomEnvironment(),.04).texture;S.environmentIntensity=.55;
  const sun=new T.DirectionalLight(0xffffff,2.1);sun.position.set(-1600,1500,900);sun.castShadow=true;Object.assign(sun.shadow.camera,{left:-2300,right:2300,top:1500,bottom:-1500,near:100,far:5000});sun.shadow.mapSize.set(2048,2048);sun.shadow.bias=-.0006;sun.shadow.normalBias=8;S.add(sun);
  const add=(g,m,x,y,z)=>{const o=new T.Mesh(g,m);o.position.set(x,y,z);o.receiveShadow=true;S.add(o);return o;};
  add(new T.BoxGeometry(4300,40,1330),new T.MeshStandardMaterial({color:0x2f8a5c,roughness:.85}),0,-72,0);
  const rail=new T.MeshStandardMaterial({color:0x9aa7ba,metalness:.8,roughness:.35});add(new T.BoxGeometry(4300,110,46),rail,0,-70,-700);add(new T.BoxGeometry(4300,110,46),rail,0,-70,700);
  const mat=new T.MeshStandardMaterial({vertexColors:true,metalness:.72,roughness:.34,side:T.DoubleSide}),NX=116,NZ=62;
  const geo=new T.PlaneGeometry(1,1,NX,NZ);geo.rotateX(-Math.PI/2);geo.setAttribute('color',new T.BufferAttribute(new Float32Array(geo.attributes.position.count*3),3));
  const mesh=new T.Mesh(geo,mat);mesh.castShadow=mesh.receiveShadow=true;mesh.frustumCulled=false;S.add(mesh);
  const C=new OrbitControls(cam,cv);C.enablePan=false;C.enableZoom=false;C.maxPolarAngle=1.5;C.minPolarAngle=.05;C.enableDamping=true;
  let L=3000,W=1219,cur=null,to=null,k=1,raf=0;const V=new T.Vector3();
  const VIEWS={iso:[-22,27,1],top:[0,88,1.08],low:[-78,9,.8]};let goal=null;
  const dist=()=>{const a=cam.aspect;return 3500/(2*Math.tan(15*Math.PI/180)*a)*1.13+700;};
  function view(v,now){const[a,e,m]=VIEWS[v],d=dist()*m*(v==='low'?.85:1),A=a*Math.PI/180,E=e*Math.PI/180;goal=new T.Vector3(d*Math.sin(A)*Math.cos(E),d*Math.sin(E),d*Math.cos(A)*Math.cos(E));if(now){cam.position.copy(goal);goal=null;}kick();}
  const lerp=(a,b,t)=>a+(b-a)*t,mix=(p,q,t)=>[lerp(p[0],q[0],t),lerp(p[1],q[1],t),lerp(p[2],q[2],t)];
  const SV=[.70,.73,.78],AM=[.95,.55,.08],RD=[.80,.10,.05],GY=[.36,.39,.46];
  const col=(h,m)=>{if(m<.5)return GY;const a=Math.abs(h);return a<.7?SV:a<1.1?mix(SV,AM,(a-.7)/.4):a<1.6?mix(AM,RD,(a-1.1)/.5):RD;};
  function paint(H){let lo=9;for(const v of H.h)if(v<lo)lo=v;const base=-36-lo*UP;const p=geo.attributes.position,c=geo.attributes.color;const n=(NX+1)*(NZ+1);
    for(let i=0;i<n;i++){const ix=i%(NX+1),iz=(i/(NX+1))|0,h=H.h[i],q=col(h,H.m[i]);p.setXYZ(i,(ix/NX-.5)*L,base+h*UP,(iz/NZ-.5)*W);c.setXYZ(i,q[0],q[1],q[2]);}
    p.needsUpdate=c.needsUpdate=true;geo.computeVertexNormals();}
  // g: 줄(앞→뒤) nl × 폭 nw, null = 레이저가 못 본 줄
  function sample(g,nl,nw){const ok=[];for(let r=0;r<nl;r++)if(g[r*nw]!=null)ok.push(r);const N=(NX+1)*(NZ+1),h=new Float32Array(N),m=new Float32Array(N);if(!ok.length)return{h,m};
    const near=r=>ok.reduce((b,x)=>Math.abs(x-r)<Math.abs(b-r)?x:b,ok[0]);
    for(let i=0;i<N;i++){const ix=i%(NX+1),iz=(i/(NX+1))|0,fr=(1-ix/NX)*(nl-1),fc=iz/NZ*(nw-1),r0=fr|0,r1=Math.min(nl-1,r0+1),c0=fc|0,c1=Math.min(nw-1,c0+1),a=near(r0),b=near(r1);
      const at=(r)=>lerp(g[r*nw+c0],g[r*nw+c1],fc-c0);h[i]=lerp(at(a),at(b),fr-r0);m[i]=(a===r0||b===r1)?1:0;}return{h,m};}
  function set(g,nl,nw,cut,wd){L=cut||3000;W=wd||1219;to=sample(g,nl,nw);cur=cur||{h:new Float32Array(to.h.length),m:to.m};const from=cur.h.slice();k=0;const t0=performance.now();
    cancelAnimationFrame(raf);(function step(t){k=Math.min(1,Math.max(0,(t-t0)/420));const e=1-Math.pow(1-k,3);cur={h:to.h.map((v,i)=>lerp(from[i],v,e)),m:to.m};paint(cur);draw();if(k<1)raf=requestAnimationFrame(step);})(t0);}
  function draw(){R.render(S,cam);const r=box.getBoundingClientRect();onDraw&&onDraw((x,y,z)=>{V.set(x,y,z).project(cam);return[(V.x+1)/2*r.width,(1-V.y)/2*r.height];},L,W);}
  let live=0;function kick(){if(live)return;live=1;let still=0;(function f(){if(!cv.isConnected){live=0;R.dispose();return;}let mv=false;if(goal){cam.position.lerp(goal,.14);mv=true;if(cam.position.distanceTo(goal)<4){cam.position.copy(goal);goal=null;}}mv=C.update()||mv;cam.lookAt(0,0,0);draw();still=mv?0:still+1;if(still<20)requestAnimationFrame(f);else live=0;})();}
  C.addEventListener('start',()=>{goal=null;kick();});C.addEventListener('change',()=>{if(!live)kick();});
  const size=()=>{const r=box.getBoundingClientRect();if(!r.width)return;R.setSize(r.width,r.height,false);cam.aspect=r.width/r.height;cam.updateProjectionMatrix();view('iso',true);};
  new ResizeObserver(size).observe(box);size();return{set,view};
}
