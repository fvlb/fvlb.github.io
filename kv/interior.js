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
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
const camera = new THREE.PerspectiveCamera(76, 1, .025, 100);
camera.rotation.order = 'YXZ';
const scene = new THREE.Scene();
scene.background = new THREE.Color('#c2dfeb');
const material = (color, roughness = .72) => new THREE.MeshStandardMaterial({color, roughness});
const cream = material('#f4f0e5'), white = material('#fcfaf4', .23);
const oak = material('#bd936b'), sage = material('#819988'), steel = material('#aab7b6', .26);
const dark = material('#313c3b'), glass = material('#6b8990', .16), tile = material('#b4c9bf', .35);
const fabric = material('#ddcdb7'), grout = material('#dcd8cd');
const plaster = material('#fff8eb'), stone = material('#f7f0dd', .5);
const upholstery = material('#819988'), towel = material('#d9b293');
const loader = new THREE.TextureLoader(new THREE.LoadingManager(()=>{if(group) updateSun()}));
const repeats = new Map();
function finish(surface, asset, span, relief) {
  for(const [property,key] of [['map','color'],['normalMap','normal'],['roughnessMap','rough']]){
    const map=loader.load(photoMaps[asset][key]);
    map.wrapS=map.wrapT=THREE.RepeatWrapping;
    map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
    if(key==='color')map.colorSpace=THREE.SRGBColorSpace;
    surface[property]=map;
  }
  surface.normalScale.setScalar(relief);
  repeats.set(surface,span);
}
oak.color.set('#fff3dc');
finish(oak,'oak_veneer_01',1.25,.45);
finish(plaster,'beige_wall_001',1.8,.22);
finish(upholstery,'rough_linen',.38,.6);
finish(stone,'marble_01',1.3,.24);
for(const [surface,base] of [[fabric,upholstery],[towel,upholstery],[tile,stone]]){
  for(const property of ['map','normalMap','roughnessMap'])surface[property]=base[property];
  surface.normalScale.copy(base.normalScale);repeats.set(surface,repeats.get(base));
}
steel.metalness=.8;glass.metalness=.42;white.roughness=.21;
const reflection = new THREE.WebGLCubeRenderTarget(128,{type:THREE.HalfFloatType});
const probe = new THREE.CubeCamera(.025,20,reflection);
let group, width, depth, height, yaw, pitch, obstacles, daylight;
function mesh(geometry, surface, x, y, z) {
  const obj = new THREE.Mesh(geometry, surface);
  obj.position.set(x,y,z); obj.castShadow = obj.receiveShadow = true;
  group.add(obj);
  return obj;
}
function box(x,y,z,w,h,d,m) {
  const geometry=new THREE.BoxGeometry(w,h,d);
  const span=repeats.get(m);
  if(span){
    const {position,normal,uv}=geometry.attributes;
    for(let i=0;i<position.count;i++){
      const a=x+position.getX(i),b=y+position.getY(i),c=z+position.getZ(i);
      if(Math.abs(normal.getY(i))>.5)uv.setXY(i,c/span,a/span);
      else uv.setXY(i,b/span,(Math.abs(normal.getX(i))>.5?c:a)/span);
    }
  }
  return mesh(geometry,m,x,y,z);
}
function cylinder(x,y,z,r,h,m) {
  return mesh(new THREE.CylinderGeometry(r,r,h,48),m,x,y,z);
}
function block(x,z,w,d) { obstacles.push([x-w/2,z-d/2,x+w/2,z+d/2]); }
function light(x,y,z,intensity,color) {
  const lamp = new THREE.PointLight(color,intensity,9);
  lamp.castShadow=true;
  lamp.shadow.mapSize.set(512,512);
  lamp.shadow.camera.near=.04;
  lamp.shadow.camera.far=9;
  lamp.shadow.bias=-.0002;
  lamp.shadow.normalBias=.008;
  lamp.position.set(x,y,z); group.add(lamp);
}
const pane = new THREE.MeshPhysicalMaterial({
  color:'#ddf3ef', transparent:true, opacity:.095, roughness:.08,
  metalness:.12, depthWrite:false, side:THREE.DoubleSide
});
const seal = material('#596463'), enamel=material('#faf7ed',.32);
const curtainMaterial=fabric.clone();
curtainMaterial.color.set('#fffbef');curtainMaterial.side=THREE.DoubleSide;
function sash(left,right,bottom,top,z,handle){
  const w=right-left,h=top-bottom,c=(left+right)/2;
  for(const x of [left+.025,right-.025])box(x,(top+bottom)/2,z,.05,h,.067,enamel);
  for(const y of [bottom+.025,top-.025])box(c,y,z,w,.05,.067,enamel);
  for(const x of [left+.053,right-.053])box(x,(top+bottom)/2,z,.009,h-.09,.019,seal);
  for(const y of [bottom+.053,top-.053])box(c,y,z,w-.095,.009,.019,seal);
  const glazing=box(c,(top+bottom)/2,z,w-.112,h-.112,.008,pane);
  glazing.castShadow=false;
  if(handle){
    box(right-.032,(top+bottom)/2,z+.045,.023,.084,.023,steel);
    box(right-.032,(top+bottom)/2-.031,z+.074,.016,.083,.025,enamel);
    for(const y of [bottom+.16,top-.18])cylinder(left+.025,y,z+.03,.013,.082,enamel);
  }
}
function curtain(x,w,bottom,top){
  const geo=new THREE.PlaneGeometry(w,top-bottom,48,8);
  const {position,uv}=geo.attributes;
  for(let i=0;i<position.count;i++){
    const u=uv.getX(i),v=uv.getY(i),wave=Math.sin(8*Math.PI*u);
    position.setXYZ(i,position.getX(i)*(1+.12*(1-v)),position.getY(i)+.012*wave*(1-v),.038*wave+.012*Math.sin(5*u+3*v));
  }
  geo.computeVertexNormals();mesh(geo,curtainMaterial,x,(top+bottom)/2,.17);
}
function courtyard(){
  const ground=material('#929777'),leaf=material('#677f56'),bark=material('#766857');
  box(width/2,-15.8,-28,95,.2,65,ground);
  for(let i=-5;i<=5;i++){
    const x=i*4.8,z=-30-2*Math.cos(i),y=-4+1.6*Math.sin(i*7);
    cylinder(x,-9,z,.22,13,bark);
    for(let j=0;j<4;j++){
      const crown=mesh(new THREE.IcosahedronGeometry(1,2),leaf,x+1.3*Math.sin(j*2.7),y+j*.45,z+Math.cos(j));
      crown.scale.set(2.2,2.7,1.9);crown.castShadow=false;
    }
  }
}
function windowWall(left, size, balcony=false) {
  const sill=.9,top=2.39,start=balcony?left-.77:left,end=left+size,z=-.17;
  // The frame sits behind the inner wall face: the reveals are actual surfaces.
  box(start/2,height/2,-.12,start,height,.32,plaster);
  box((end+width)/2,height/2,-.12,width-end,height,.32,plaster);
  box((start+end)/2,(height+top)/2,-.12,end-start,height-top,.32,plaster);
  box(left+size/2,sill/2,-.12,size,sill,.32,plaster);
  for(const x of [start,end])box(x,(top+(balcony&&x===start?0:sill))/2,-.066,.018,top-(balcony&&x===start?0:sill),.22,cream);
  box((start+end)/2,top,-.066,end-start,.018,.22,cream);
  sash(left,left+size/2,sill,top,z,true);sash(left+size/2,end,sill,top,z,false);
  if(balcony){
    sash(start,left,.03,2.25,z,true);sash(start,left,2.25,top,z,false);
    box((start+left)/2,.48,z,.67,.82,.039,enamel);
    const edge=loggia.front.map(([x,y])=>[(x-74)/130,(y-202)/130]);
    const slab=new THREE.Shape();
    slab.moveTo(edge[0][0],0);
    for(const [x,z] of edge)slab.lineTo(x,-z);
    slab.lineTo(edge[2][0],0);slab.closePath();
    for(const y of [-.06,loggia.ceiling]){
      mesh(new THREE.ExtrudeGeometry(slab,{depth:.06,bevelEnabled:false}),cream,0,y,0).rotation.x=-Math.PI/2;
    }
    for(let i=1;i<edge.length;i++){
      const [x,z]=edge[i-1],[u,v]=edge[i],length=Math.hypot(u-x,v-z);
      const section=new THREE.Group(),first=group.children.length;
      box(length/2,loggia.parapet/2,0,length,loggia.parapet,.08,cream);
      for(let j=0;j<2;j++)sash(j*length/2,(j+1)*length/2,loggia.parapet,loggia.ceiling,0,false);
      section.add(...group.children.slice(first));group.add(section);
      section.position.set(x,0,z);section.rotation.y=-Math.atan2(v-z,u-x);
    }
    for(const [x,z] of [edge[0],edge[2]])box(x,loggia.ceiling/2,z/2,.08,loggia.ceiling,-z,cream);
  }
  box(left+size/2,.887,-.03,size+.10,.036,.36,enamel);
  const rw=size*.74,mid=left+size/2;
  box(mid,.49,.103,rw,.53,.083,enamel);
  box(mid,.49,.152,rw,.53,.018,enamel);
  for(let x=mid-rw/2+.025;x<mid+rw/2-.012;x+=.028)box(x,.757,.108,.012,.002,.048,seal);
  for(const y of [.27,.72]){const pipe=cylinder(mid,y,.115,.019,rw+.12,enamel);pipe.rotation.z=Math.PI/2}
  cylinder(mid+rw/2+.045,.14,.115,.014,.28,enamel);
  box(mid+rw/2+.05,.71,.13,.073,.035,.042,steel);
  cylinder(mid+rw/2+.07,.75,.13,.024,.056,enamel);
  const rod=cylinder((start+end)/2,2.51,.17,.012,end-start+.29,steel);rod.rotation.z=Math.PI/2;
  const bottom=balcony?.08:.96;
  for(const x of [start+.055,end-.055])curtain(x,balcony?.30:.23,bottom,2.49);
  courtyard();
  const sun=new THREE.DirectionalLight('#fff0cb',balcony?1.55:2.4);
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
  const wall=bath?tile:plaster;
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
    box(x+w/2,.002,z+d/2,w-.004,.008,d-.004,wood?oak:bath?tile:stone);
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
  box(1.55,1.30,.646,.285,.48,.014,grout);
  box(1.55,1.30,.656,.274,.469,.012,tile);
  box(1.65,1.30,.668,.018,.055,.013,steel);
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
  // Towel draped over a rail above the long side of the bath.
  box(.71,1.32,depth-.11,.67,.023,.023,steel);
  box(.71,1.09,depth-.13,.44,.47,.022,towel);
  box(.71,.895,depth-.143,.44,.018,.006,fabric);
  box(.88,.017,1.48,.65,.023,.31,upholstery);
}
function chair(x,z,dir){
  for(const a of [-.16,.16])for(const b of [-.16,.16])box(x+a,.23,z+b,.036,.46,.036,oak);
  box(x,.46,z,.40,.055,.40,upholstery);box(x,.66,z+dir*.18,.40,.37,.045,upholstery);
}
function kitchen(){
  windowWall(1.1,1.56);doorway(.95,depth-.05);
  const x=width-.34;
  box(x,.90,.34,.60,1.80,.60,steel);
  box(x-.307,1.08,.34,.025,.025,.58,dark);
  box(x-.33,1.28,.53,.035,.28,.025,dark);
  box(x,.45,1.39,.60,.86,1.46,oak);box(x,.90,1.39,.65,.045,1.46,stone);
  // 15 cm square backsplash between the worktop and the upper cabinets.
  for(let y=.925;y<1.63;y+=.15)for(let z=.66;z<depth-.04;z+=.15){
    const h=Math.min(.15,1.63-y),d=Math.min(.15,depth-.04-z);
    box(width-.046,y+h/2,z+d/2,.013,h-.003,d-.003,enamel);
  }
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
  cylinder(tx-.12,.775,tz,.084,.013,white);
  bowl(tx-.12,tz,.087,.087,[[.78,.78],[1,.865],[.89,.865],[.78,.79],[0,.79]],white,1);
  const handle=mesh(new THREE.TorusGeometry(.026,.006,8,24),white,tx-.066,.828,tz);
  handle.scale.y=1.15;
  box(x, .94,1.33,.26,.026,.39,oak);
}
function living(){
  windowWall(1.58,1.15,true);
  doorway(width-.05,3.83,true,.9);
  box(1.06,.23,4.22,2,.34,1.6,oak);box(1.06,.44,4.22,1.99,.19,1.59,cream);
  box(.09,.53,4.22,.08,.9,1.60,oak);box(1.34,.56,4.22,1.4,.09,1.60,upholstery);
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
let tracer,sky,traceLibrary,traceFrame=0,tracing=false,traceVersion=0;
const traceButton=document.querySelector('#trace'),quality=document.querySelector('#quality');
function stopTrace(){
  tracing=false;traceVersion++;cancelAnimationFrame(traceFrame);
  traceButton.textContent='Трассировка кадра';quality.value='';
}
function render(){
  if(tracing)stopTrace();
  camera.rotation.set(pitch,yaw,0,'YXZ');renderer.render(scene,camera);
}
function loadTracer(){
  if(!traceLibrary)traceLibrary=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='tracer.min.js';
    script.onload=resolve;script.onerror=()=>{traceLibrary=null;reject(Error('Не удалось загрузить модуль трассировки'))};
    document.head.append(script);
  });
  return traceLibrary;
}
traceButton.onclick=async()=>{
  if(tracing){render();return}
  if(!renderer.capabilities.isWebGL2 || !renderer.extensions.has('EXT_color_buffer_float')){
    quality.value='Для трассировки нужен WebGL 2 с поддержкой float. Быстрый вид доступен.';return;
  }
  tracing=true;
  const version=++traceVersion;
  traceButton.textContent='Вернуться к прогулке';quality.value='Подготовка кадра…';
  const failed=error=>{console.error(error);render();quality.value='Не удалось рассчитать кадр на этом устройстве.'};
  try{
    await loadTracer();
    if(version!==traceVersion)return;
    if(!tracer){
      tracer=new ApartmentTracing.WebGLPathTracer(renderer);
      tracer.textureSize.set(512,512);tracer.tiles.set(3,3);
      tracer.bounces=4;tracer.minSamples=1;tracer.fadeDuration=0;tracer.renderDelay=0;
      sky=new ApartmentTracing.GradientEquirectTexture(64);
      sky.topColor.set('#c8e3ff');sky.bottomColor.set('#b5ae98');sky.update();
    }
    tracer.renderScale=Math.min(1,960/(canvas.clientWidth*renderer.getPixelRatio()));
    const environment=scene.environment;
    // Sample the diffuser as a luminous disk-sized area rather than a point.
    const ceilingLamp=group.children.find(object=>object.isPointLight);
    const area=new THREE.RectAreaLight(ceilingLamp.color,ceilingLamp.intensity/(.3*.3),.3,.3);
    area.position.copy(ceilingLamp.position);area.rotation.x=-Math.PI/2;
    group.add(area);ceilingLamp.visible=false;
    scene.environment=sky;
    try{tracer.setScene(scene,camera)}finally{
      scene.environment=environment;group.remove(area);ceilingLamp.visible=true;
    }
    function sample(){
      if(version!==traceVersion)return;
      try{
        tracer.renderSample();
        const samples=Math.floor(tracer.samples);
        quality.value=`${samples} / 64 выборок`;
        if(samples<64)traceFrame=requestAnimationFrame(sample);
      }catch(error){failed(error)}
    }
    sample();
  }catch(error){failed(error)}
};
function updateSun(){
  const hour=Number(document.querySelector('#hour').value);
  document.querySelector('#clock').value=hour+':00';
  if(daylight){
    const {up,south,east}=courtyardSun(document.querySelector('#season').selectedIndex,hour);
    daylight.visible=up>0&&south>0;
    daylight.position.copy(daylight.target.position).add(new THREE.Vector3(-east,up,-south).multiplyScalar(5));
  }
  // Capture the current room once per lighting change for glazed surfaces and metal.
  scene.environment=null;
  probe.position.set(width*.47,1.38,depth*.53);
  probe.update(renderer,scene);
  reflection.texture.needsPMREMUpdate=true;
  scene.environment=reflection.texture;
  render();
}
function load(){
  if(group){
    group.traverse(o=>{if(o.geometry)o.geometry.dispose();if(o.shadow)o.shadow.dispose()});
    scene.remove(group);
  }
  group=new THREE.Group();scene.add(group);obstacles=[];daylight=null;
  const config=rooms[room.selectedIndex];[width,depth,height]=config.size;
  document.querySelector('#windowView').hidden=room.selectedIndex===1;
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
document.querySelector('#windowView').onclick=()=>{
  const livingRoom=room.selectedIndex===2;
  camera.position.set(livingRoom?1.82:2.08,1.62,livingRoom?2.45:1.88);
  camera.lookAt(livingRoom?1.74:1.86,1.36,0);
  yaw=camera.rotation.y;pitch=camera.rotation.x;render();
};
document.querySelector('#snapshot').onclick=()=>{
  if(tracing&&tracer&&tracer.samples>=1)tracer.renderSample();
  else render();
  canvas.toBlob(blob=>{
    if(!blob)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);link.download=`П-44Т-${room.selectedOptions[0].text}.png`;
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  },'image/png');
};
new ResizeObserver(()=>{
  renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);camera.aspect=canvas.clientWidth/canvas.clientHeight;
  camera.updateProjectionMatrix();render();
}).observe(canvas);
load();
