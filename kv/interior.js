/* Dimensions and coordinates in metres, measured from the window-side left corner. */
const canvas = document.querySelector('#view');
const room = document.querySelector('#room');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({canvas, antialias: true});
} catch (error) {
  document.querySelector('#error').hidden = false;
  throw error;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const camera = new THREE.PerspectiveCamera(76, 1, .025, 25);
camera.rotation.order = 'YXZ';
const scene = new THREE.Scene();
scene.background = new THREE.Color('#c2dfeb');
const material = (color, roughness = .72) => new THREE.MeshStandardMaterial({color, roughness});
const cream = material('#f4f0e5'), white = material('#fcfaf4', .23);
const oak = material('#bd936b'), sage = material('#819988'), steel = material('#aab7b6', .26);
const dark = material('#313c3b'), glass = material('#6b8990', .16), tile = material('#b4c9bf', .35);
const fabric = material('#ddcdb7'), grout = material('#dcd8cd');
// Grain is generated locally and repeats in object UV space.
const grain = document.createElement('canvas');
grain.width = grain.height = 256;
const brush = grain.getContext('2d');
brush.fillStyle = '#fff6e8'; brush.fillRect(0, 0, 256, 256);
for (let i = 0; i < 128; i++) {
  brush.strokeStyle = `rgba(94,59,25,${.04 + .08 * Math.cos(i)**2})`;
  brush.beginPath(); brush.moveTo(0,i*2); brush.bezierCurveTo(85,i*2+Math.sin(i)*10,160,i*2-4,256,i*2); brush.stroke();
}
oak.map = new THREE.CanvasTexture(grain);
oak.map.colorSpace = THREE.SRGBColorSpace;
let group, width, depth, height, yaw, pitch, obstacles, daylight;
function mesh(geometry, surface, x, y, z) {
  const obj = new THREE.Mesh(geometry, surface);
  obj.position.set(x,y,z); obj.castShadow = obj.receiveShadow = true;
  group.add(obj);
  return obj;
}
function box(x,y,z,w,h,d,m) {
  return mesh(new THREE.BoxGeometry(w,h,d),m,x,y,z);
}
function cylinder(x,y,z,r,h,m) {
  return mesh(new THREE.CylinderGeometry(r,r,h,48),m,x,y,z);
}
function block(x,z,w,d) { obstacles.push([x-w/2,z-d/2,x+w/2,z+d/2]); }
function light(x,y,z,intensity,color) {
  const lamp = new THREE.PointLight(color,intensity,9);
  lamp.position.set(x,y,z); group.add(lamp);
}
function windowWall(left, size) {
  const sill=.9, top=2.39;
  box(width/2,sill/2,0,width,sill,.08,cream);
  box(width/2,(height+top)/2,0,width,height-top,.08,cream);
  box(left/2,(top+sill)/2,0,left,top-sill,.08,cream);
  const right=width-left-size;
  box(width-right/2,(top+sill)/2,0,right,top-sill,.08,cream);
  for(const x of [left,left+size/2,left+size]) box(x,1.645,.015,.045,1.49,.08,white);
  for(const y of [sill,top]) box(left+size/2,y,0,size,.045,.08,white);
  box(left+size/2,.89,.06,size+.09,.035,.20,white);
  for(let x=left+.15;x<left+size-.12;x+=.075) box(x,.48,.08,.066,.52,.085,white);
  const sun=new THREE.DirectionalLight('#fff0cb',2.4);
  daylight=sun;sun.target.position.set(left+size/2,1.4,0);
  sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);sun.shadow.normalBias=.012;
  group.add(sun,sun.target);
}
function doorway(x,z,side=false,w=.8){
  const door=new THREE.Group();
  for(const [a,b,c,ww,hh,dd,m] of [[0,1.02,0,w,2.04,.035,oak],[-w/2,1.04,.01,.055,2.08,.06,cream],[w/2,1.04,.01,.055,2.08,.06,cream],[0,2.06,.01,w+.06,.055,.06,cream],[w*.32,1,.05,.12,.028,.05,steel]]){
    const obj=box(a,b,c,ww,hh,dd,m);door.add(obj);
  }
  door.position.set(x,0,z);door.rotation.y=side?Math.PI/2:Math.PI;group.add(door);
}
function shell(bath) {
  const wall=bath?tile:cream;
  box(width/2,-.035,depth/2,width,.07,depth,grout);
  box(width/2,height+.03,depth/2,width,.06,depth,cream);
  box(0,height/2,depth/2,.08,height,depth,wall);
  box(width,height/2,depth/2,.08,height,depth,wall);
  box(width/2,height/2,depth,width,height,.08,wall);
  if(bath){
    box(width/2,height/2,0,width,height,.08,wall);
    for(let y=.30;y<height;y+=.30){
      for(const x of [.041,width-.041])box(x,y,depth/2,.003,.006,depth,grout);
      for(const z of [.041,depth-.041])box(width/2,y,z,width,.006,.003,grout);
    }
    for(let z=.6;z<depth;z+=.6)for(const x of [.041,width-.041])box(x,height/2,z,.004,height,.006,grout);
    for(let x=.6;x<width;x+=.6)for(const z of [.041,depth-.041])box(x,height/2,z,.006,height,.004,grout);
  }
  const wood=room.selectedIndex===2,step=wood?.18:.45,length=wood?1.2:.45;
  for(let x=0;x<width;x+=step)for(let z=0;z<depth;z+=length){
    const w=Math.min(step,width-x),d=Math.min(length,depth-z);
    box(x+w/2,.002,z+d/2,w-.004,.008,d-.004,wood?oak:bath?tile:fabric);
  }
  const bulb=material('#fff3db');bulb.emissive.set('#fff0c8');bulb.emissiveIntensity=.9;
  cylinder(width/2,height-.04,depth/2,.17,.065,bulb);
  light(width/2,height-.19,depth/2,bath?7:9,'#ffefd6');
  group.add(new THREE.HemisphereLight('#fff7e6','#afa292',1.45));
}
// A continuous contoured surface: outer apron, rounded rim, inner bowl and bottom.
function bowl(x,z,w,d,rings,m,power){
  const positions=[],indices=[],n=64;
  for(const [scale,y] of rings)for(let i=0;i<n;i++){
    const a=2*Math.PI*i/n, cx=Math.cos(a),sz=Math.sin(a);
    positions.push(scale*w/2*Math.sign(cx)*Math.abs(cx)**power,y,scale*d/2*Math.sign(sz)*Math.abs(sz)**power);
  }
  for(let j=1;j<rings.length;j++)for(let i=0;i<n;i++){
    const a=(j-1)*n+i,b=(j-1)*n+(i+1)%n;indices.push(a,a+n,b,b,a+n,b+n);
  }
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geo.setIndex(indices);geo.computeVertexNormals();mesh(geo,m,x,0,z);
}
function tap(x,y,z){
  const curve=new THREE.CatmullRomCurve3([new THREE.Vector3(0,0,0),new THREE.Vector3(0,.19,0),new THREE.Vector3(-.085,.21,0),new THREE.Vector3(-.105,.15,0)]);
  mesh(new THREE.TubeGeometry(curve,20,.012,10,false),steel,x,y,z);
}
function bath(){
  doorway(.055,1.10,true,.70);
  const z=depth-.40;
  bowl(.86,z,1.50,.70,[[.94,.04],[.99,.53],[1,.56],[.98,.575],[.86,.575],[.82,.54],[.68,.22],[.62,.17],[0,.17]],white,.37);
  cylinder(1.19,.175,z,.025,.008,steel);tap(1.52,.57,z);
  cylinder(1.55,1.28,depth-.09,.012,1.25,steel);
  cylinder(1.49,1.92,depth-.13,.075,.026,steel);
  block(.86,z,1.50,.70);
  box(1.55,height/2,.32,.32,height,.64,tile);
  box(.43,.64,.15,.37,.36,.15,white);
  bowl(.43,.39,.39,.53,[[.57,.02],[.64,.23],[.96,.38],[1,.42],[.78,.43],[.69,.39],[.42,.25],[0,.25]],white,.85);
  block(.43,.32,.40,.65);
  const wx=width-.28,wz=.97;
  box(wx,.42,wz,.45,.82,.60,cream);
  const hatch=cylinder(wx-.233,.43,wz,.192,.025,steel);hatch.rotation.z=Math.PI/2;
  cylinder(wx-.252,.43,wz,.15,.018,glass).rotation.z=Math.PI/2;
  box(wx-.234,.74,wz,.012,.08,.43,steel);
  bowl(wx,wz,.49,.59,[[1,.84],[1,.91],[.85,.915],[.72,.89],[.49,.85],[0,.85]],white,.52);
  tap(width-.09,.915,wz);box(width-.05,1.55,wz,.025,.71,.56,glass);
  box(width-.075,1.94,wz,.045,.035,.50,white);block(wx,wz,.49,.60);
}
function chair(x,z,dir){
  for(const a of [-.16,.16])for(const b of [-.16,.16])box(x+a,.23,z+b,.036,.46,.036,oak);
  box(x,.46,z,.40,.055,.40,sage);box(x,.66,z+dir*.18,.40,.37,.045,sage);
}
function kitchen(){
  windowWall(1.1,1.56);doorway(.95,depth-.05);
  const x=width-.34;
  box(x,.90,.34,.60,1.80,.60,steel);
  box(x-.307,1.08,.34,.025,.025,.58,dark);
  box(x-.33,1.28,.53,.035,.28,.025,dark);
  box(x,.45,1.39,.60,.86,1.46,oak);box(x,.90,1.39,.65,.045,1.46,cream);
  for(const z of [.9,1.39,1.88]){
    box(x-.307,.46,z,.024,.76,.47,sage);box(x-.332,.77,z,.036,.021,.15,steel);
    box(x+.09,1.99,z,.38,.72,.47,cream);
  }
  bowl(x,.90,.39,.39,[[1,.926],[.86,.932],[.72,.927],[0,.927]],steel,.46);tap(x+.19,.93,.9);
  box(x,.932,1.84,.49,.012,.48,dark);
  for(const a of [-.115,.115])for(const b of [-.11,.11]){
    cylinder(x+a,.942,1.84+b,.078,.005,steel);cylinder(x+a,.946,1.84+b,.069,.004,dark);
  }
  box(x-.33,.44,1.88,.025,.48,.43,glass);
  box(x-.35,.65,1.88,.025,.028,.38,steel);block(x,depth/2,.66,depth);
  const tx=1.04,tz=.83;
  cylinder(tx,.74,tz,.375,.04,oak);cylinder(tx,.37,tz,.055,.71,dark);cylinder(tx,.03,tz,.23,.035,dark);
  chair(tx,.29,-1);chair(tx,1.38,1);block(tx,tz,.75,1.50);
}
function living(){
  windowWall(1.58,1.15);
  // Glazed loggia door beside the window.
  box(1.20,1.13,.052,.77,2.25,.04,white);box(1.20,1.54,.08,.65,1.18,.024,glass);
  doorway(width-.05,3.83,true,.9);
  box(1.06,.23,4.22,2,.34,1.6,oak);box(1.06,.44,4.22,1.99,.19,1.59,cream);
  box(.09,.53,4.22,.08,.9,1.60,oak);box(1.34,.56,4.22,1.4,.09,1.60,sage);
  for(const z of [3.82,4.61]){const p=mesh(new THREE.SphereGeometry(1,32,20),cream,.36,.55,z);p.scale.set(.23,.095,.34)}
  block(1.06,4.22,2,1.6);
  box(2.69,.76,.43,1.25,.05,.58,oak);
  for(const x of [2.13,3.24])for(const z of [.19,.67])box(x,.37,z,.045,.74,.045,dark);
  chair(2.69,1.0,1);block(2.69,.6,1.25,1.17);
  box(.34,.99,2.02,.58,1.98,1.62,oak);block(.34,2.02,.58,1.62);
}
const rooms=[
  {size:[3.25,2.13,2.63],start:[.84,1.92],look:[2.56,1.13,.97],build:kitchen},
  {size:[1.71,2.22,2.50],start:[.19,.98],look:[1.19,.80,1.75],build:bath},
  {size:[3.43,5.53,2.63],start:[3.18,3.92],look:[1.24,.96,2.76],build:living}
];
function render(){camera.rotation.set(pitch,yaw,0,'YXZ');renderer.render(scene,camera)}
function updateSun(){
  const hour=Number(document.querySelector('#hour').value);
  document.querySelector('#clock').value=hour+':00';
  if(daylight){
    const {up,south,east}=courtyardSun(document.querySelector('#season').selectedIndex,hour);
    daylight.visible=up>0&&south>0;
    daylight.position.copy(daylight.target.position).add(new THREE.Vector3(-east,up,-south).multiplyScalar(5));
  }
  render();
}
function load(){
  if(group){
    group.traverse(o=>{if(o.geometry)o.geometry.dispose();if(o.shadow)o.shadow.dispose()});
    scene.remove(group);
  }
  group=new THREE.Group();scene.add(group);obstacles=[];daylight=null;
  const config=rooms[room.selectedIndex];[width,depth,height]=config.size;
  shell(room.selectedIndex===1);config.build();
  camera.position.set(config.start[0],1.62,config.start[1]);
  camera.lookAt(...config.look);yaw=camera.rotation.y;pitch=camera.rotation.x;updateSun();
}
function move(forward,side){
  const pos=camera.position;
  const x=pos.x+.12*(-forward*Math.sin(yaw)+side*Math.cos(yaw));
  const z=pos.z+.12*(-forward*Math.cos(yaw)-side*Math.sin(yaw));
  if(x>.11&&z>.11&&x<width-.11&&z<depth-.11&&!obstacles.some(([l,t,r,b])=>x>l-.06&&x<r+.06&&z>t-.06&&z<b+.06))pos.set(x,1.62,z);
  render();
}
canvas.onpointerdown=e=>{canvas.focus();canvas.setPointerCapture(e.pointerId)};
canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId)){
  yaw-=e.movementX*.005;pitch=Math.max(-1.48,Math.min(1.48,pitch-e.movementY*.005));render();
}};
const keys={ArrowUp:[1,0],ArrowDown:[-1,0],ArrowLeft:[0,-1],ArrowRight:[0,1],KeyW:[1,0],KeyS:[-1,0],KeyA:[0,-1],KeyD:[0,1]};
document.onkeydown=e=>{if(e.target.tagName!=='SELECT'&&keys[e.code]){e.preventDefault();move(...keys[e.code])}};
document.querySelector('#forward').onclick=()=>move(1,0);document.querySelector('#back').onclick=()=>move(-1,0);
room.onchange=load;document.querySelector('#reset').onclick=load;
document.querySelector('#season').onchange=updateSun;document.querySelector('#hour').oninput=updateSun;
new ResizeObserver(()=>{
  renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);camera.aspect=canvas.clientWidth/canvas.clientHeight;
  camera.updateProjectionMatrix();render();
}).observe(canvas);
load();
