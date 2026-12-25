'use strict';

const byId = id => document.getElementById(id);
const stage = byId('stage');
const canvas = byId('guides');
const context = canvas.getContext('2d');
const camera = byId('camera');
const cameraOverlay = byId('camera-overlay');
const imageOverlay = byId('image-overlay');
const frames = new Map();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const fixed = (value, places = 1) => Number(value.toFixed(places));
const copy = value => structuredClone(value);
const makeNodes = (cols, rows) => Array.from({length: (cols + 1) * (rows + 1)}, () => ({x:0,y:0,z:0}));
const initialLayer = (id, name, demo, x, y, w, h) => ({id,name,demo,url:'',visible:true,x,y,w,h});

let project = {
  version: 1, width: 1920, height: 1080, cols: 6, rows: 4,
  nodes: makeNodes(6,4),
  layers: [
    initialLayer('demo-wave','Wave field','wave',0,0,2/3,1),
    initialLayer('demo-spectrum','Spectrum','spectrum',2/3,0,1/3,1)
  ],
  reference: {type:'camera',deviceId:'',image:'',name:'',overlay:false,opacity:.5,placement:'above'},
  view: {yaw:0,pitch:0,roll:0,panX:0,panY:0,zoom:1,grid:true}
};
let surfaceNode = 17;
let activeLayer = project.layers[0].id;
let panel = 'surface';
let tool = 'nodes';
let display = false;
let enteredFullscreen = false;
let drag = null;
let stream = null;
let cameraRequest = 0;
let cameraPending = false;
let history = [];
let future = [];
let frameQueued = false;
let toastTimer;
let view = {};

function flash(message) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3600);
}

function historyButtons() {
  byId('undo').disabled = !history.length;
  byId('redo').disabled = !future.length;
}

function checkpoint(previous = copy(project)) {
  history.push(previous);
  if (history.length > 16) history.shift();
  future = [];
  historyButtons();
}

function change(action) {
  const previous = copy(project);
  action();
  checkpoint(previous);
  refresh();
}

function stepHistory(redo) {
  const source = redo ? future : history;
  const target = redo ? history : future;
  if (!source.length) return;
  target.push(project);
  project = source.pop();
  if (stream && (project.reference.type !== 'camera' || project.reference.deviceId !== stream.getVideoTracks()[0]?.getSettings().deviceId)) stopCamera();
  refresh();
}

function active() {
  return project.layers.find(layer => layer.id === activeLayer);
}

function point(u,v) {
  const gx = clamp(u * project.cols,0,project.cols);
  const gy = clamp(v * project.rows,0,project.rows);
  const x = Math.min(project.cols - 1, Math.floor(gx));
  const y = Math.min(project.rows - 1, Math.floor(gy));
  const i = y * (project.cols + 1) + x;
  const stride = project.cols + 1;
  const corners = [project.nodes[i], project.nodes[i+1], project.nodes[i+stride], project.nodes[i+stride+1]];
  const a = gx - x, b = gy - y;
  const blend = key => (corners[0][key] * (1-a) + corners[1][key] * a) * (1-b)
    + (corners[2][key] * (1-a) + corners[3][key] * a) * b;
  return {x:(u-.5)*project.width+blend('x'),y:(v-.5)*project.height+blend('y'),z:blend('z')};
}

function getView() {
  const width = stage.clientWidth, height = stage.clientHeight;
  const padding = display ? 0 : Math.min(140, width * .17);
  const scale = Math.min((width-padding)/project.width,(height-padding)/project.height);
  return {
    width,height,scale:scale*(display ? 1 : project.view.zoom),
    yaw:display ? 0 : project.view.yaw,pitch:display ? 0 : project.view.pitch,
    roll: display ? 0 : project.view.roll,
    panX: display ? 0 : project.view.panX * width,
    panY: display ? 0 : project.view.panY * height,
    focal: Math.max(project.width,project.height)*2
  };
}

function screen(p) {
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
  const cx = Math.cos(view.pitch), sx = Math.sin(view.pitch);
  const x = p.x*cy+p.z*sy;
  const z = -p.x*sy+p.z*cy;
  const y = p.y*cx-z*sx;
  const depth = p.y*sx+z*cx;
  const perspective = view.focal/Math.max(view.focal*.18,view.focal-depth);
  const cos = Math.cos(view.roll), sin = Math.sin(view.roll);
  return {
    w:1/perspective,
    x:view.width/2+view.panX+(x*cos-y*sin)*view.scale*perspective,
    y:view.height/2+view.panY+(x*sin+y*cos)*view.scale*perspective
  };
}

function nodePosition(index) {
  const row = Math.floor(index/(project.cols+1)), col = index%(project.cols+1);
  return point(col/project.cols,row/project.rows);
}

function homography(corners,width,height) {
  const [a,b,c,d] = corners;
  const dx1 = b.x-c.x, dx2 = d.x-c.x, dx3 = a.x-b.x+c.x-d.x;
  const dy1 = b.y-c.y, dy2 = d.y-c.y, dy3 = a.y-b.y+c.y-d.y;
  const det = dx1*dy2-dx2*dy1;
  if (Math.abs(det) < .001) return null;
  const g = (dx3*dy2-dx2*dy3)/det;
  const h = (dx1*dy3-dx3*dy1)/det;
  if (1+g < .005 || 1+h < .005 || 1+g+h < .005) return null;
  return [
    (b.x-a.x+g*b.x)/width,(b.y-a.y+g*b.y)/width,0,g/width,
    (d.x-a.x+h*d.x)/height,(d.y-a.y+h*d.y)/height,0,h/height,
    0,0,1,0,a.x,a.y,0,1
  ];
}

function demoPage(kind) {
  const isWave = kind === 'wave';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:100%;height:100%;overflow:hidden;background:${isWave?'#241331':'#26101f'};color:#fff;font-family:monospace}
  canvas{width:100%;height:100%;display:block}
  </style></head><body><canvas></canvas><script>
  const c=document.querySelector('canvas'),g=c.getContext('2d');
  let paused=false,phase=0,last=0;
  window.addEventListener('message',e=>{
    if(e.source!==parent) return;
    if(e.data.type==='click') paused=!paused;
    if(e.data.type==='pointermove') phase=e.data.u*6;
  });
  function draw(t){
    if(paused){last=t;requestAnimationFrame(draw);return;}
    phase+=(t-last)*.00025;
    last=t;
    const w=c.clientWidth,h=c.clientHeight;
    if(c.width!==w||c.height!==h){c.width=w;c.height=h;}
    if(!w||!h){requestAnimationFrame(draw);return}
    const wave=${isWave}, time=phase;
    const bg=g.createLinearGradient(0,0,w,h);
    bg.addColorStop(0,wave?'#21142e':'#331726');
    bg.addColorStop(.65,wave?'#51213f':'#6b253f');
    bg.addColorStop(1,wave?'#28182f':'#2e1529');
    g.fillStyle=bg;g.fillRect(0,0,w,h);
    g.lineWidth=Math.max(1,Math.min(w,h)/400);
    const halo=g.createRadialGradient(w*.57,h*.51,0,w*.57,h*.51,w*.58);
    halo.addColorStop(0,wave?'#b1487b88':'#d7835277');halo.addColorStop(1,'#0000');
    g.fillStyle=halo;g.fillRect(0,0,w,h);
    for(let i=0;i<(wave?48:36);i++){
      g.beginPath();
      const progress=i/(wave?48:36);
      g.strokeStyle=wave?'hsla('+(272+i*1.65)+', 74%,'+(61+13*Math.sin(i*.2))+'%,.8)':'hsla('+(9+i*1.02)+', 93%, 68%,.78)';
      for(let j=0;j<=100;j++){
        const u=j/100;
        if(wave){
          const x=u*w;
          const y=h*(.17+progress*.65 + .23*Math.sin(u*5.3+progress*2.9+time)*Math.sin(u*2.9+.1) + .1*Math.cos(u*9.5-progress*2.9+time));
          if(j)g.lineTo(x,y);else g.moveTo(x,y);
        }else{
          const y=u*h;
          const x=w*(.02+progress*.95+.1*Math.sin(u*8+progress*4+time)+.13*Math.sin(u*4-progress*4-time));
          if(j)g.lineTo(x,y);else g.moveTo(x,y);
        }
      }
      g.stroke();
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
  <\/script></body></html>`;
}

function syncFrames() {
  const ids = new Set(project.layers.map(layer => layer.id));
  for (const [id, slot] of frames) {
    if (!ids.has(id)) {
      stopSource(slot);
      slot.wrapper.remove();
      slot.svg?.remove();
      frames.delete(id);
    }
  }
  for (const layer of project.layers) {
    if (!frames.has(layer.id)) {
      const element = document.createElement('iframe');
      element.className = 'surface';
      element.addEventListener('load',()=>{
        const current=frames.get(layer.id);
        if(current?.element!==element) return;
        detachAdapter(current);
        scheduleRender();
      });
      element.setAttribute('allow','autoplay; fullscreen');
      element.referrerPolicy = 'strict-origin-when-cross-origin';
      const wrapper = document.createElement('div');
      wrapper.className = 'mesh-wrapper';
      wrapper.append(element);
      byId('projection').append(wrapper);
      frames.set(layer.id,{element,wrapper,key:null});
    }
    const slot = frames.get(layer.id);
    slot.element.title = layer.name;
    const key = layer.url || layer.demo || (layer.tabOnly ? 'shared-tab' : 'empty');
    if (key === slot.key) continue;
    stopSource(slot);
    clearTiles(slot);
    slot.key = key;
    slot.element.setAttribute('sandbox',layer.url ? 'allow-scripts allow-same-origin allow-forms' : 'allow-scripts allow-same-origin');
    if (layer.url) {
      slot.element.removeAttribute('srcdoc');
      slot.element.src = layer.url;
    } else {
      slot.element.removeAttribute('src');
      slot.element.srcdoc = layer.tabOnly && !layer.url ? '<body style="background:black"></body>' : layer.demo ? demoPage(layer.demo) :
        '<!doctype html><html style="background:#372437;color:#f0c6c3;font:26px system-ui;display:grid;place-items:center;height:100%"><body>Add an embed URL in the Layer inspector.</body></html>';
    }
  }
}

function path(points,close=false) {
  context.beginPath();
  points.forEach((p,index) => index ? context.lineTo(p.x,p.y) : context.moveTo(p.x,p.y));
  if (close) context.closePath();
}

function drawGrid(points) {
  const stride = project.cols+1;
  const outline = [points[0],points[project.cols],points.at(-1),points[project.rows*stride]];
  context.fillStyle = '#bda0a31c';
  context.strokeStyle = '#f5cb9c90';
  path(outline,true);
  context.fill();
  context.stroke();
  context.strokeStyle = '#e6b1ad85';
  context.lineWidth = 1;
  for (let y=0;y<=project.rows;y++) {
    path(points.slice(y*stride,(y+1)*stride)); context.stroke();
  }
  for (let x=0;x<=project.cols;x++) {
    path(Array.from({length:project.rows+1},(_,y) => points[y*stride+x])); context.stroke();
  }
  if (tool !== 'nodes') return;
  points.forEach((p,index) => {
    const selected = index === surfaceNode;
    context.beginPath();
    context.arc(p.x,p.y,selected ? 6 : 3.2,0,Math.PI*2);
    context.fillStyle = selected ? '#f2c987' : '#372437';
    context.strokeStyle = selected ? '#ffe0b5' : '#e4adac';
    context.fill();
    context.stroke();
  });
  drawGizmo(points[surfaceNode]);
}

const axes = ['x','y','z'];
const axisColors = ['#ff9299','#f9cf80','#c6afff'];
const turn = 2*Math.PI;
const wrap = radians => Math.atan2(Math.sin(radians),Math.cos(radians));
const degrees = radians => Math.round(radians*180/Math.PI);
let gizmo = 'move';
let handles = [];

function drawGizmo(center,origin=nodePosition(surfaceNode),mode=gizmo) {
  context.save();
  context.font = 'bold 12px monospace';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.shadowColor = '#140c1b';
  context.shadowBlur = 4;
  axes.forEach((axis,i) => {
    const radius = 40+17*i;
    const color = axisColors[i];
    const sample = screen({...origin,[axis]:origin[axis]+1});
    const dx = sample.x-center.x, dy = sample.y-center.y;
    const length = Math.hypot(dx,dy);
    let angle = length < view.scale*.22 ? [-.65,-2.4,2.35][i] : Math.atan2(dy,dx);
    // Separate axes that project onto the same line when viewed edge-on.
    while (handles.some(handle => Math.abs(wrap(angle-handle.angle))<.48)) angle += .52;
    const direction = {x:Math.cos(angle),y:Math.sin(angle)};
    const rotation = mode === 'rotate';
    const theta = rotation ? [-.55,-1.57,-2.6][i] : angle;
    const distance = rotation ? radius : 58;
    const tip = {x:center.x+distance*Math.cos(theta),y:center.y+distance*Math.sin(theta)};
    handles.push({axis,angle,center,tip,radius,direction,speed:Math.max(length,view.scale*.6)});
    context.strokeStyle = color;
    context.lineWidth = drag?.axis === axis ? 4 : 2;
    if (rotation) {
      context.beginPath();
      context.arc(center.x,center.y,radius,0,turn);
    } else path([center,tip]);
    context.stroke();
    context.beginPath();
    context.arc(tip.x,tip.y,10,0,turn);
    context.fillStyle = color;
    context.fill();
    context.fillStyle = '#221427';
    context.fillText(axis.toUpperCase(),tip.x,tip.y);
  });
  if (drag?.axis) {
    context.fillStyle = '#fff2dc';
    const value = drag.kind === 'rotate' ? degrees(drag.angle)+'°' : fixed((drag.frame ? active().mesh.nodes[frameIndex] : project.nodes[surfaceNode])[drag.axis])+' px';
    context.fillText(drag.axis.toUpperCase()+' '+value,center.x,center.y+94);
  }
  context.restore();
}

function hitHandle(target) {
  for (const handle of handles) {
    const {center,tip,radius,direction} = handle;
    const x = target.x-center.x, y = target.y-center.y;
    if (Math.hypot(target.x-tip.x,target.y-tip.y)<12) return handle;
    if ((tool === 'layers' ? frameMode : gizmo) === 'rotate') {
      if (Math.abs(Math.hypot(x,y)-radius)<6) return handle;
    } else {
      const along = x*direction.x+y*direction.y;
      if (along>12 && along<58 && Math.abs(x*direction.y-y*direction.x)<5) return handle;
    }
  }
}

function rotateMesh(target) {
  const {center,axis,previous,pivot} = drag;
  const theta = Math.atan2(target.y-center.y,target.x-center.x);
  drag.angle += wrap(theta-drag.last);
  drag.last = theta;
  const cos = Math.cos(drag.angle), sin = Math.sin(drag.angle);
  const index = axes.indexOf(axis);
  const a = axes[(index+1)%3], b = axes[(index+2)%3];
  const mesh = drag.frame && previous.layers.find(l=>l.id===activeLayer).mesh;
  const selected = mesh ? frameIndex : surfaceNode;
  const stride = mesh ? mesh.us.length : project.cols+1;
  const next = (mesh || previous).nodes.map((offset,i) => {
    if (i === selected) return offset;
    const col = i%stride, row = Math.floor(i/stride);
    if (drag.local && (Math.abs(col-selected%stride)>1 || Math.abs(row-Math.floor(selected/stride))>1)) return offset;
    const base = mesh ? basePoint(active(),i) : {x:(col/project.cols-.5)*project.width,y:(row/project.rows-.5)*project.height,z:0};
    const u = base[a]+offset[a]-pivot[a], v = base[b]+offset[b]-pivot[b];
    return {...offset,[a]:pivot[a]+cos*u-sin*v-base[a],[b]:pivot[b]+sin*u+cos*v-base[b]};
  });
  if (next.every(node => axes.every(key => Math.abs(node[key])<=nodeLimit(key)))) (mesh ? active().mesh : project).nodes = next;
}


function render() {
  frameQueued = false;
  view = getView();
  if (!view.width || !view.height) return;
  project.layers.forEach((layer,index) => {
    const element = frames.get(layer.id)?.element;
    if (!element) return;
    const width = Math.max(1,Math.round(project.width*layer.w));
    const height = Math.max(1,Math.round(project.height*layer.h));
    const slot = frames.get(layer.id);
    const visible = layer.visible && (!layer.tabOnly || layer.url || slot.video);
    slot.wrapper.style.visibility = visible ? 'visible' : 'hidden';
    element.inert = !display || !layer.visible;
    if (!visible) return;
    slot.wrapper.style.zIndex = index+1;
    element.style.width = width+'px';
    element.style.height = height+'px';
    const mesh=geometry(layer);
    connectAdapter(layer,slot);
    const demo = !layer.url && layer.demo && !layer.tiles && element.contentDocument?.querySelector('canvas');
    if(slot.video || demo || slot.bitmap) {
      projectTexture(slot,mesh,slot.video || demo || slot.bitmap);
      projectionInput(slot,mesh,layer);
      element.inert=true;
      return;
    }
    removeTexture(slot);
    if(layer.url && interactiveMode(layer)!=='mesh') {
      nativeFrame(slot,mesh,width,height);
    } else if(layer.tiles && mesh.rows*mesh.cols<=36) {
      tileFrame(slot,mesh,width,height);
    } else {
      if(slot.tiles?.length) clearTiles(slot);
      element.style.display='block';
      element.style.clipPath='';
      mapFrame(slot,mesh,width,height);
    }
  });
  // Keep all guide and reference overlays above the rasterized iframe stack.
  byId('projection').style.zIndex = '0';
  if (display) return;
  const ratio = Math.min(window.devicePixelRatio || 1,3);
  const width = Math.round(view.width*ratio), height = Math.round(view.height*ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  context.setTransform(ratio,0,0,ratio,0,0);
  context.clearRect(0,0,view.width,view.height);
  handles = [];
  if (project.view.grid) drawGrid(project.nodes.map((_,i) => screen(nodePosition(i))));
  const layer = active();
  if (layer?.visible && tool === 'layers') {
    drawLayer(layer);
  }
  const tilted = Math.abs(view.yaw)+Math.abs(view.pitch)+Math.abs(view.roll) > .001;
  byId('angles').textContent = 'X '+degrees(view.pitch)+'°  Y '+degrees(view.yaw)+'°  Z '+degrees(view.roll)+'°';
  byId('view-label').textContent = tilted ? 'ORBIT VIEW' : 'FRONT VIEW';
  byId('scale-label').textContent = Math.round(project.view.zoom*100)+'%';
  const frontScale = Math.min((view.width-Math.min(140,view.width*.17))/project.width,(view.height-Math.min(140,view.width*.17))/project.height);
  const imgWidth = frontScale * project.width, imgHeight = frontScale * project.height;
  Object.assign(imageOverlay.style,{width:imgWidth+'px',height:imgHeight+'px',left:(view.width-imgWidth)/2+'px',top:(view.height-imgHeight)/2+'px'});
}

function scheduleRender() {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(render);
}

function fill(id,value) {
  const element = byId(id);
  if (element !== document.activeElement) element.value = value;
}

function syncInspector() {
  const layer = active();
  byId('surface-panel').hidden = panel !== 'surface';
  byId('layer-panel').hidden = panel !== 'layer' || !layer;
  byId('no-layer').hidden = panel !== 'layer' || !!layer;
  for (const name of ['surface','layer']) {
    const tab = byId('tab-'+name);
    tab.classList.toggle('selected',panel === name);
    tab.setAttribute('aria-pressed',panel === name);
  }
  for (const [id,value] of Object.entries({'out-w':project.width,'out-h':project.height,cols:project.cols,rows:project.rows})) fill(id,value);
  const preset = project.width+'x'+project.height;
  fill('preset',[...byId('preset').options].some(option => option.value === preset) ? preset : 'custom');
  const node = project.nodes[surfaceNode];
  byId('node-label').textContent = node ? 'C'+(surfaceNode%(project.cols+1)+1)+' · R'+(Math.floor(surfaceNode/(project.cols+1))+1) : 'NONE';
  for (const axis of ['x','y','z']) {
    byId('node-'+axis).disabled = !node;
    fill('node-'+axis,node ? fixed(node[axis]) : '');
  }
  byId('reset-node').disabled = !node;
  byId('divide').disabled = project.cols === 24 && project.rows === 24;
  if (!layer) return;
  syncMeshTools(layer);
  fill('source-name',layer.name);
  fill('url',layer.url);
  byId('source-hint').textContent = layer.demo && !layer.url ? 'Built-in sample. Apply a URL to replace it.' : 'Enter a website URL or a site path such as /codingwork/p5Fun/.';
  for (const field of ['x','y','w','h']) fill('layer-'+field,fixed(layer[field]*100,2));
  byId('cell-x').max = project.cols;
  byId('cell-y').max = project.rows;
  const index = project.layers.indexOf(layer);
  byId('back').disabled = index === 0;
  byId('front').disabled = index === project.layers.length-1;
}

function renderSources() {
  const list = byId('sources');
  list.replaceChildren();
  const count=liveLayers().length;
  byId('tab-count').textContent=count+' / '+tabLimit+' live';
  byId('add-tab').disabled=!!pendingShare || count>=tabLimit || project.layers.length>=24;
  byId('add-tab').textContent=pendingShare ? 'Choosing tab…' : '＋ Share tab';
  byId('arrange-tabs').disabled=liveLayers().filter(layer=>layer.visible).length<2;
  byId('source-count').textContent = project.layers.length;
  byId('add').disabled = byId('add-sketch').disabled = project.layers.length >= 24;
  for (const layer of [...project.layers].reverse()) {
    const row = document.createElement('div');
    row.className = 'source-row'+(layer.id === activeLayer ? ' active' : '');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'source-name';
    button.setAttribute('aria-pressed',layer.id === activeLayer);
    const icon = document.createElement('span');
    icon.className = 'source-swatch';
    icon.setAttribute('aria-hidden','true');
    const live=!!frames.get(layer.id)?.video;
    icon.classList.toggle('live',live);
    icon.textContent = live ? 'LIVE' : layer.tabOnly && !layer.url ? 'OFF' : '▣';
    const name = document.createElement('span');
    name.className = 'name-text';
    name.textContent = layer.name;
    button.title = layer.name;
    button.append(icon,name);
    button.addEventListener('click',() => {
      activeLayer = layer.id;
      panel = 'layer';
      setTool('layers');
      refresh();
    });
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'visibility';
    eye.textContent = layer.visible ? '◉' : '○';
    eye.setAttribute('aria-label','Show '+layer.name);
    eye.setAttribute('aria-pressed',layer.visible);
    eye.addEventListener('click',() => change(() => { layer.visible = !layer.visible; }));
    row.append(button,eye);
    list.append(row);
  }
}

function syncReference() {
  const reference = project.reference;
  const usingImage = reference.type === 'image' && !!reference.image;
  const usingCamera = reference.type === 'camera' && !!stream;
  const preview = byId('reference-image');
  for (const img of [preview,imageOverlay]) {
    if (reference.image && img.getAttribute('src') !== reference.image) img.src = reference.image;
    if (!reference.image) img.removeAttribute('src');
  }
  preview.hidden = !usingImage;
  camera.hidden = !usingCamera;
  cameraOverlay.hidden = display || !usingCamera || !reference.overlay;
  imageOverlay.hidden = display || !usingImage || !reference.overlay;
  cameraOverlay.style.opacity = reference.opacity;
  imageOverlay.style.opacity = reference.opacity;
  stage.classList.toggle('reference-behind',reference.placement === 'behind');
  stage.classList.toggle('blend-reference',reference.placement === 'behind' && reference.overlay && reference.opacity > 0 && (usingImage || usingCamera));
  fill('reference-placement',reference.placement);
  byId('camera-empty').hidden = usingCamera || usingImage;
  byId('cam-state').textContent = usingCamera ? 'LIVE' : usingImage ? 'IMAGE' : 'OFF';
  byId('cam-toggle').textContent = usingCamera ? 'Disable camera' : cameraPending ? 'Connecting…' : 'Enable camera';
  byId('cam-toggle').disabled = cameraPending;
  byId('image-toggle').textContent = usingImage ? 'Replace reference image' : 'Upload reference image';
  byId('overlay-cam').checked = reference.overlay;
  byId('opacity-value').textContent = Math.round(reference.opacity*100)+'%';
  fill('camera-opacity',reference.opacity);
  if ([...byId('cameras').options].some(option => option.value === reference.deviceId)) fill('cameras',reference.deviceId);
}

function refresh() {
  if (!active()) activeLayer = project.layers.at(-1)?.id;
  surfaceNode = clamp(surfaceNode,0,project.nodes.length-1);
  project.layers.forEach(layerMesh);
  syncFrames();
  renderSources();
  syncInspector();
  syncReference();
  byId('grid-toggle').setAttribute('aria-pressed',project.view.grid);
  byId('mesh-status').textContent = project.width+' × '+project.height+'  /  '+project.cols+' × '+project.rows;
  historyButtons();
  scheduleRender();
}

function setTool(next) {
  tool = next;
  byId('orbit-controls').hidden = tool !== 'orbit';
  for (const [id,value] of [['node-tool','nodes'],['layer-tool','layers'],['orbit-tool','orbit']]) {
    byId(id).classList.toggle('selected',next === value);
    byId(id).setAttribute('aria-pressed',next === value);
  }
  if (tool === 'nodes' && !project.view.grid) {
    project.view.grid = true;
    byId('grid-toggle').setAttribute('aria-pressed',true);
  }
  stage.classList.toggle('orbit',tool === 'orbit');
  stage.classList.toggle('layers',tool === 'layers');
  byId('help').textContent = {
    nodes:gizmo === 'move' ? 'Drag a node or its X, Y, Z handles.' : 'Drag a ring to rotate around the selected node.',
    layers:'Drag a corner to snap. Drag inside to move.',
    orbit:'Drag to orbit. Shift-drag to roll. Scroll to zoom.'
  }[tool];
  scheduleRender();
}

function resizeMesh(cols,rows) {
  const nodes = Array.from({length:(cols+1)*(rows+1)},(_,i) => {
    const u = (i%(cols+1))/cols, v = Math.floor(i/(cols+1))/rows;
    const p = point(u,v);
    return {x:p.x-(u-.5)*project.width,y:p.y-(v-.5)*project.height,z:p.z};
  });
  Object.assign(project,{cols,rows,nodes});
  for(const layer of project.layers) {
    if(layer.snapped) snapBounds(layer);
    else layerMesh(layer);
  }
}

function numberFrom(id,min,max,fallback,round=false) {
  const element = byId(id);
  const value = element.valueAsNumber;
  const result = Number.isFinite(value) ? clamp(round ? Math.round(value) : value,min,max) : fallback;
  element.value = result;
  return result;
}

function updateOutput(width,height) {
  const xScale = width/project.width, yScale = height/project.height;
  const offsets = project.nodes.concat(...project.layers.map(layer=>layer.mesh?.nodes || []));
  offsets.forEach(node => { node.x *= xScale; node.y *= yScale; node.z *= Math.max(width,height)/Math.max(project.width,project.height); });
  const limit = 8*Math.max(width,height);
  for (const node of offsets) {
    for (const axis of axes) node[axis] = clamp(node[axis],-limit,limit);
  }
  project.width = width;
  project.height = height;
}

function bind(id,event,handler) {
  byId(id).addEventListener(event,handler);
}

bind('preset','change',event => {
  if (event.target.value === 'custom') { byId('out-w').focus(); return; }
  const [width,height] = event.target.value.split('x').map(Number);
  change(() => updateOutput(width,height));
});
bind('out-w','change',() => change(() => updateOutput(numberFrom('out-w',64,8192,project.width,true),project.height)));
bind('out-h','change',() => change(() => updateOutput(project.width,numberFrom('out-h',64,8192,project.height,true))));
bind('cols','change',() => change(() => resizeMesh(numberFrom('cols',1,24,project.cols,true),project.rows)));
bind('rows','change',() => change(() => resizeMesh(project.cols,numberFrom('rows',1,24,project.rows,true))));
bind('divide','click',() => change(() => resizeMesh(Math.min(24,project.cols*2),Math.min(24,project.rows*2))));
for (const axis of ['x','y','z']) {
  bind('node-'+axis,'change',() => {
    const node = project.nodes[surfaceNode];
    const limit = nodeLimit(axis);
    if (node) change(() => { node[axis] = numberFrom('node-'+axis,-limit,limit,node[axis]); });
  });
}
bind('reset-node','click',() => change(() => { project.nodes[surfaceNode] = {x:0,y:0,z:0}; }));
bind('reset-mesh','click',() => change(() => { project.nodes = makeNodes(project.cols,project.rows); }));
for (const mode of ['move','rotate']) {
  bind(mode+'-mode','click',() => {
    gizmo = mode;
    for (const item of ['move','rotate']) {
      const button = byId(item+'-mode');
      button.classList.toggle('selected',item === mode);
      button.setAttribute('aria-pressed',item === mode);
    }
    byId('rotation-settings').hidden = mode !== 'rotate';
    setTool('nodes');
  });
}
bind('node-tool','click',() => { panel = 'surface'; setTool('nodes'); syncInspector(); });
bind('layer-tool','click',() => { panel = 'layer'; setTool('layers'); syncInspector(); });
bind('orbit-tool','click',() => setTool('orbit'));
bind('tab-surface','click',() => { panel = 'surface'; syncInspector(); });
bind('tab-layer','click',() => { panel = 'layer'; syncInspector(); });
bind('grid-toggle','click',() => {
  project.view.grid = !project.view.grid;
  byId('grid-toggle').setAttribute('aria-pressed',project.view.grid);
  scheduleRender();
});
bind('fit','click',() => {
  Object.assign(project.view,{yaw:0,pitch:0,roll:0,panX:0,panY:0,zoom:1});
  scheduleRender();
});
bind('undo','click',() => stepHistory(false));
bind('redo','click',() => stepHistory(true));

function embedUrl(value) {
  if (!value) return '';
  const path = /^(?:\/?codingwork\/)?p5fun(?:\/index\.html|\/)?$/i.test(value) ? '/codingwork/p5Fun/' : value;
  const url = new URL(path,location.origin+'/');
  if (location.hostname==='www.sujitjoshi.com' && url.hostname==='sujitjoshi.com') url.host=location.host;
  if (/^\/codingwork\/p5fun(?:\/index\.html|\/)?$/i.test(url.pathname) && url.origin===location.origin) {
    url.pathname='/codingwork/p5Fun/';
  }
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || (url.origin === location.origin && url.pathname.replace(/\/?(index[.]html)?$/, "") === location.pathname.replace(/\/?(index[.]html)?$/, ""))) {
    throw new Error('Choose an HTTP or HTTPS page other than this editor, without credentials.');
  }
  if (location.protocol === 'https:' && url.protocol === 'http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) {
    throw new Error('This page requires an HTTPS embed URL.');
  }
  return url.href;
}

bind('add-sketch','click',()=>{
  if(project.layers.length>=24) return;
  const layer=initialLayer(crypto.randomUUID(),'p5Fun','',.2,.2,.6,.6);
  layer.url=embedUrl('p5fun');
  layer.mode='canvas';
  activeLayer=layer.id;
  panel='layer';
  frameMode='bounds';
  setTool('layers');
  change(()=>project.layers.push(layer));
});
bind('add','click',() => {
  frameMode='bounds';
  const layer = initialLayer(crypto.randomUUID?.() ?? String(Date.now()),'Iframe '+(project.layers.length+1),'',.15,.15,.45,.45);
  activeLayer = layer.id;
  panel = 'layer';
  setTool('layers');
  change(() => project.layers.push(layer));
  byId('url').focus();
});
bind('source-name','change',event => {
  const layer = active();
  const name = event.target.value.trim() || layer.name;
  event.target.value = name;
  change(() => { layer.name = name; });
});
bind('url-form','submit',event => {
  event.preventDefault();
  try {
    const url = embedUrl(byId('url').value.trim());
    change(() => {
      const layer=active();
      layer.url=url;
      if(url && new URL(url).origin===location.origin) layer.mode='canvas';
      else if(layer.mode==='canvas') layer.mode='native';
    });
    if(url) byId('interaction').scrollIntoView({block:'nearest'});
    flash(url ? 'Choose Display interaction in the Layer inspector.' : 'Embed URL cleared.');
  } catch (error) { flash(error.message); }
});
for (const key of ['x','y','w','h']) {
  bind('layer-'+key,'change',() => {
    const layer = active();
    const max = {x:1-layer.w,y:1-layer.h,w:1-layer.x,h:1-layer.y}[key];
    const min = key === 'w' || key === 'h' ? .005 : 0;
    change(() => { layer.snapped=false; layer[key] = numberFrom('layer-'+key,min*100,max*100,layer[key]*100)/100; });
  });
}
bind('cell-fit','click',() => {
  const x = numberFrom('cell-x',1,project.cols,1,true)-1;
  const y = numberFrom('cell-y',1,project.rows,1,true)-1;
  change(() => Object.assign(active(),{snapped:true,x:x/project.cols,y:y/project.rows,w:1/project.cols,h:1/project.rows}));
});
bind('surface-fit','click',() => change(() => Object.assign(active(),{snapped:true,x:0,y:0,w:1,h:1})));
bind('remove','click',() => change(() => { project.layers = project.layers.filter(layer => layer.id !== activeLayer); }));
function reorder(direction) {
  const index = project.layers.indexOf(active());
  const target = index + direction;
  if (!project.layers[target]) return;
  change(() => {
    [project.layers[index],project.layers[target]] = [project.layers[target],project.layers[index]];
  });
}
bind('back','click',() => reorder(-1));
bind('front','click',() => reorder(1));

let frameMode='bounds';
let frameIndex=0;

function snapBounds(layer,keepSize=false) {
  for (const [start,size,count] of [['x','w',project.cols],['y','h',project.rows]]) {
    let low=clamp(Math.round(layer[start]*count),0,count-1);
    const span=keepSize ? Math.max(1,Math.round(layer[size]*count)) :
      Math.max(1,Math.round((layer[start]+layer[size])*count)-low);
    low=Math.min(low,count-span);
    layer[start]=low/count;
    layer[size]=span/count;
  }
  layer.snapped=true;
  layerMesh(layer);
}

function syncMeshTools(layer) {
  const mesh=layerMesh(layer);
  const slot=frames.get(layer.id);
  const connected=!!slot?.video;
  const mode=interactiveMode(layer);
  byId('interaction').value=mode;
  byId('interaction').disabled=connected || !layer.url;
  const localSketch=layer.url && new URL(layer.url).origin===location.origin;
  byId('copy-adapter').hidden=mode!=='canvas' || !layer.url || connected || localSketch;
  byId('interaction-tip').textContent=connected ?
    (slot.player?'Click the projected player to play or pause. Click the bottom 12% to seek.':'This capture supplies video only.') :
    !layer.url ? (layer.demo?'In Display, move the pointer to change the pattern and click to pause.':'Apply an embed URL to choose an interaction mode.') :
    mode==='native' ? 'Use links, typing, scrolling and native player controls in Display. Only the four corner nodes set the warp.' :
    mode==='canvas' ? (slot.bitmap?'Connected. Use the projected canvas in Display.':localSketch?'Looking for a canvas on this site. Use Website for HTML controls.':'Add the adapter tag to the sketch and reload. For Three.js, enable preserveDrawingBuffer on the renderer. The preview uses four corners until connected.') :
    'Share a source for full mesh warping. YouTube embeds opened here support play, pause and seeking in Display.';
  byId('live-source').hidden=!connected && !layer.tabOnly && (!layer.url || mode!=='mesh');
  byId('connect-source').disabled=!connected && (!!pendingShare || liveLayers().length>=tabLimit);
  byId('live-state').textContent=connected ? 'Live mesh connected' : 'Live face mapping';
  byId('live-help').textContent=connected ? 'Control playback in the shared tab. Reconnect after opening a project.' :
    'Preview only. Open the source tab and start playback. Come back here, choose Share source tab, then select “Source · '+layer.name+'”.';
  if(!connected && !layer.url) byId('live-help').textContent='Choose a tab to reconnect it to this mesh.';
  if(connected && slot.player) byId('live-help').textContent='Keep the source tab open. Reconnect after opening a saved project.';
  byId('open-source').hidden=connected || !layer.url;
  byId('connect-source').textContent=connected ? 'Disconnect source' : 'Share source tab';
  const oversized=(mesh.us.length-1)*(mesh.vs.length-1)>36;
  byId('tile-mode').checked=!!layer.tiles;
  byId('tile-mode').disabled=connected || (oversized && !layer.tiles);
  byId('tile-mode').parentElement.hidden=connected || mode!=='mesh';
  byId('tile-tip').hidden=connected || mode!=='mesh';
  byId('tile-tip').textContent=oversized ? 'Above 36 cells, the single-frame renderer is used.' :
    'For embeds that ignore warping. Each cell loads a separate page and may play out of sync.';
  frameIndex=clamp(frameIndex,0,mesh.nodes.length-1);
  byId('segments').textContent=(mesh.us.length-1)+' × '+(mesh.vs.length-1);
  for (const [id,selected] of Object.entries({bounds:frameMode==='bounds',warp:frameMode!=='bounds',
    'frame-move':frameMode==='move','frame-rotate':frameMode==='rotate'})) {
    byId(id).classList.toggle('selected',selected);
    byId(id).setAttribute('aria-pressed',selected);
  }
  byId('warp-tools').hidden=frameMode==='bounds';
  byId('frame-extent').hidden=frameMode!=='rotate';
  byId('split').disabled=layer.steps===4;
  for(const key of axes) fill('frame-'+key,fixed(mesh.nodes[frameIndex][key]));
  byId('mesh-tip').textContent=frameMode==='bounds' ?
    'Drag a square to a surface node. Each crossed grid line adds a segment.' :
    'Select an iframe node. Shift-drag adjusts depth. Match surface clears local edits.';
}

function editFrame(mode) {
  frameMode=mode;
  panel='layer';
  setTool('layers');
  syncInspector();
  byId('help').textContent=mode==='bounds' ? 'Drag a corner to snap. Drag inside to move.' :
    'Select a node and drag a handle to '+mode+'.';
}
for(const [id,mode] of Object.entries({bounds:'bounds',warp:'move','frame-move':'move','frame-rotate':'rotate'})) {
  bind(id,'click',()=>editFrame(mode));
}
bind('interaction','change',event=>change(()=>{
  active().mode=event.target.value;
  if(active().mode!=='mesh') active().tiles=false;
}));
bind('copy-adapter','click',async()=>{
  const url=new URL('canvas-adapter.js',location.href);
  const tag='<script src="'+url.href+'" data-parent="'+location.origin+'"></script>';
  try {await navigator.clipboard.writeText(tag);flash('Adapter tag copied. Add it to the sketch page.');}
  catch {window.prompt('Copy this canvas adapter tag',tag);}
});
bind('open-source','click',()=>{
  const layer=active();
  const slot=frames.get(layer.id);
  slot.player?.close();
  slot.player=null;
  const channel=crypto.randomUUID();
  const url=new URL(layer.url);
  if(/^(www\.)?youtube(-nocookie)?\.com$/.test(url.hostname) && url.pathname.startsWith('/embed/')) {
    slot.player=new BroadcastChannel(channel);
  }
  const hash=encodeURIComponent(JSON.stringify([layer.name,layer.url,channel]));
  window.open('source.html#'+hash,'_blank','noopener');
});
bind('connect-source','click',()=>shareSource(active()));
bind('add-tab','click',()=>shareSource(null));
bind('arrange-tabs','click',()=>change(()=>{
  const layers=liveLayers().filter(layer=>layer.visible);
  const columns=Math.ceil(Math.sqrt(layers.length));
  const rows=Math.ceil(layers.length/columns);
  layers.forEach((layer,i)=>{
    const row=Math.floor(i/columns);
    const rowSize=Math.min(columns,layers.length-row*columns);
    Object.assign(layer,{x:(i%columns)/rowSize,y:row/rows,w:1/rowSize,h:1/rows,snapped:false});
  });
}));
bind('tile-mode','change',event=>change(()=>{ active().tiles=event.target.checked; }));
bind('snap','click',()=>{
  change(()=>{
    const layer=active();
    snapBounds(layer);
    const {mesh}=layer;
    mesh.nodes.forEach((node,i)=>{
      const col=i%mesh.us.length,row=Math.floor(i/mesh.us.length);
      if (!col || !row || col===mesh.us.length-1 || row===mesh.vs.length-1) Object.assign(node,{x:0,y:0,z:0});
    });
  });
  editFrame('bounds');
});
bind('split','click',()=>{
  const layer=active();
  const stride=layer.mesh.us.length;
  const col=frameIndex%stride,row=Math.floor(frameIndex/stride);
  change(()=>{
    layer.steps=(layer.steps || 1)*2;
    frameIndex=2*row*(2*stride-1)+2*col;
  });
  editFrame('move');
});
bind('clear-warp','click',()=>change(()=>{
  active().mesh=null;
  active().steps=1;
}));
bind('reset-frame-node','click',()=>change(()=>{active().mesh.nodes[frameIndex]={x:0,y:0,z:0};}));
for(const key of axes) bind('frame-'+key,'change',()=>change(()=>{
  const node=active().mesh.nodes[frameIndex];
  node[key]=numberFrom('frame-'+key,-nodeLimit(key),nodeLimit(key),node[key]);
}));

function drawLayer(layer) {
  const {points,corners,border,rows,cols,stride}=geometry(layer);
  context.save();
  context.strokeStyle='#f2c987';
  context.lineWidth=2;
  path(border,true);
  context.stroke();
  if (frameMode==='bounds') {
    for (const i of corners) {
      const p=points[i];
      context.fillStyle='#f2c987';
      context.fillRect(p.x-6,p.y-6,12,12);
    }
    context.fillStyle='#efb8bb';
    for(let i=0;i<project.nodes.length;i++){
      const p=screen(nodePosition(i));
      context.beginPath();
      context.arc(p.x,p.y,3,0,turn);
      context.fill();
    }
  } else {
    context.lineWidth=1;
    context.strokeStyle='#ffdb96be';
    for(let y=1;y<rows;y++){path(points.slice(y*stride,(y+1)*stride));context.stroke();}
    for(let x=1;x<cols;x++){path(points.filter((_,i)=>i%stride===x));context.stroke();}
    points.forEach((p,i)=>{
      context.fillStyle=i===frameIndex ? '#fff1a6' : '#362039';
      context.beginPath();
      context.arc(p.x,p.y,i===frameIndex?6:3.5,0,turn);
      context.fill();context.stroke();
    });
    drawGizmo(points[frameIndex],layerPoint(layer,frameIndex),frameMode);
  }
  context.restore();
}

function startLayerDrag(target,handle,event) {
  const layer=active();
  const {points,corners}=geometry(layer);
  if (frameMode==='bounds') {
    const corner=corners.findIndex(i=>Math.hypot(points[i].x-target.x,points[i].y-target.y)<14);
    if(corner<0) return false;
    drag={kind:'corner',corner,layer,initial:copy(layer)};
    return true;
  }
  if(handle && !event.shiftKey) {
    drag={...handle,kind:frameMode,frame:true,node:{...layer.mesh.nodes[frameIndex]},
      pivot:layerPoint(layer,frameIndex),angle:0,local:byId('frame-extent').value==='local',
      last:Math.atan2(target.y-handle.center.y,target.x-handle.center.x)};
    return true;
  }
  let nearest=12,index=-1;
  points.forEach((p,i)=>{
    const distance=Math.hypot(target.x-p.x,target.y-p.y);
    if(distance<nearest){nearest=distance;index=i;}
  });
  if(index<0) return false;
  frameIndex=index;
  drag={kind:'node',frame:true,index,node:{...layer.mesh.nodes[index]},point:layerPoint(layer,index),depth:event.shiftKey};
  return true;
}

function snapCorner(target) {
  const {layer,initial,corner}=drag;
  let nearest=Infinity,index=0;
  project.nodes.forEach((_,i)=>{
    const p=screen(nodePosition(i));
    const distance=Math.hypot(target.x-p.x,target.y-p.y);
    if(distance<nearest){nearest=distance;index=i;}
  });
  const col=index%(project.cols+1),row=Math.floor(index/(project.cols+1));
  const left=corner===0 || corner===3,top=corner<2;
  const oppositeX=clamp(Math.round((initial.x+(left?initial.w:0))*project.cols),left?1:0,project.cols-(left?0:1));
  const oppositeY=clamp(Math.round((initial.y+(top?initial.h:0))*project.rows),top?1:0,project.rows-(top?0:1));
  const x=left?Math.min(col,oppositeX-1):Math.max(col,oppositeX+1);
  const y=top?Math.min(row,oppositeY-1):Math.max(row,oppositeY+1);
  Object.assign(layer,{x:Math.min(x,oppositeX)/project.cols,y:Math.min(y,oppositeY)/project.rows,
    w:Math.abs(x-oppositeX)/project.cols,h:Math.abs(y-oppositeY)/project.rows,
    snapped:true,mesh:copy(initial.mesh)});
  const mesh=layerMesh(layer);
  mesh.nodes[geometry(layer).corners[corner]]={x:0,y:0,z:0};
}

function nodeLimit(axis) {
  return Math.max(project.width,project.height)*8;
}

function localPointer(event) {
  const rect = stage.getBoundingClientRect();
  return {x:event.clientX-rect.left,y:event.clientY-rect.top};
}

function inside(target,polygon) {
  let hit = false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y>target.y) !== (b.y>target.y) && target.x<(b.x-a.x)*(target.y-a.y)/(b.y-a.y)+a.x) hit = !hit;
  }
  return hit;
}

function solveDelta(dx,dy,a,b) {
  const det = a.x*b.y-a.y*b.x;
  if (Math.abs(det) < 1e-6) return [0,0];
  return [(dx*b.y-dy*b.x)/det,(a.x*dy-a.y*dx)/det];
}

stage.addEventListener('pointerdown',event => {
  if (display || drag || (event.button !== 0 && event.button !== 1)) return;
  const target = localPointer(event);
  view = getView();
  const handle = hitHandle(target);
  if (event.button === 1 && event.shiftKey) {
    drag = {kind:'pan',x:project.view.panX,y:project.view.panY};
  } else if (tool === 'orbit' || event.button === 1 || event.altKey) {
    const axis = event.shiftKey ? 'roll' : tool === 'orbit' ? byId('orbit-axis').value : 'free';
    drag = {kind:'orbit',rotationAxis:axis,start:{...project.view}};
  } else if (tool === 'nodes' && project.view.grid && handle && !event.shiftKey) {
    drag = {...handle,kind:gizmo,pivot:nodePosition(surfaceNode),angle:0,
      local:byId('extent').value === 'local',
      last:Math.atan2(target.y-handle.center.y,target.x-handle.center.x)};
  } else if (tool === 'nodes' && project.view.grid) {
    let nearest = 14;
    let index = -1;
    project.nodes.forEach((_,i) => {
      const p = screen(nodePosition(i));
      const distance = Math.hypot(p.x-target.x,p.y-target.y);
      if (distance < nearest) { nearest = distance; index = i; }
    });
    if (index === -1) return;
    surfaceNode = index;
    panel = 'surface';
    drag = {kind:'node',index,node:{...project.nodes[index]},point:nodePosition(index),depth:event.shiftKey};
    syncInspector();
  } else if (tool === 'layers' && active()?.visible && startLayerDrag(target,handle,event)) {
    panel = 'layer';
    syncInspector();
  } else if (tool === 'layers') {
    const layer = [...project.layers].reverse().find(item => item.visible && inside(target,geometry(item).border));
    if (frameMode!=='bounds' && layer===active()) return;
    if (!layer) return;
    activeLayer = layer.id;
    frameMode='bounds';
    panel = 'layer';
    drag = {kind:'layer',layer,startX:layer.x,startY:layer.y,original:copy(layer.mesh)};
    renderSources();
    syncInspector();
  } else return;
  event.preventDefault();
  stage.focus({preventScroll:true});
  Object.assign(drag,{target,pointer:event.pointerId,previous:['orbit','pan'].includes(drag.kind) ? null : copy(project),moved:false});
  stage.setPointerCapture(event.pointerId);
  stage.classList.add('dragging');
  scheduleRender();
});

stage.addEventListener('pointermove',event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  const target = localPointer(event);
  const dx = target.x-drag.target.x, dy = target.y-drag.target.y;
  if (!drag.moved && Math.hypot(dx,dy)<2) return;
  drag.moved = true;
  if (drag.kind === 'pan') {
    project.view.panX = drag.x+dx/view.width;
    project.view.panY = drag.y+dy/view.height;
  } else if (drag.kind === 'orbit') {
    const {start,rotationAxis} = drag;
    if (rotationAxis === 'free') {
      project.view.yaw = wrap(start.yaw+dx*.008);
      project.view.pitch = wrap(start.pitch-dy*.008);
    } else {
      project.view[rotationAxis] = wrap(start[rotationAxis]+(dx-dy)*.008);
    }
  } else if (drag.kind === 'corner') {
    snapCorner(target);
    syncInspector();
  } else if (drag.kind === 'rotate') {
    rotateMesh(target);
  } else if (drag.kind === 'move') {
    const {axis,direction,speed} = drag;
    const value = (drag.frame ? drag.node : drag.previous.nodes[surfaceNode])[axis]+(dx*direction.x+dy*direction.y)/speed;
    const node = drag.frame ? active().mesh.nodes[frameIndex] : project.nodes[surfaceNode];
    node[axis] = clamp(value,-nodeLimit(axis),nodeLimit(axis));
    syncInspector();
  } else if (drag.kind === 'node') {
    const node = drag.frame ? active().mesh.nodes[drag.index] : project.nodes[drag.index];
    if (drag.depth) {
      node.z = clamp(drag.node.z-dy/view.scale,-nodeLimit('z'),nodeLimit('z'));
    } else {
      const p = drag.point;
      const origin = screen(p), alongX = screen({...p,x:p.x+1}), alongY = screen({...p,y:p.y+1});
      const [x,y] = solveDelta(dx,dy,{x:alongX.x-origin.x,y:alongX.y-origin.y},{x:alongY.x-origin.x,y:alongY.y-origin.y});
      node.x = clamp(drag.node.x+x,-nodeLimit('x'),nodeLimit('x'));
      node.y = clamp(drag.node.y+y,-nodeLimit('y'),nodeLimit('y'));
    }
    syncInspector();
  } else {
    const layer = drag.layer;
    const u = drag.startX+layer.w/2, v = drag.startY+layer.h/2;
    const sample = .001;
    const p = screen(point(u,v)), a = screen(point(u+sample,v)), b = screen(point(u,v+sample));
    const [x,y] = solveDelta(dx,dy,{x:a.x-p.x,y:a.y-p.y},{x:b.x-p.x,y:b.y-p.y});
    layer.mesh = drag.original;
    layer.x = clamp(drag.startX+x*sample,0,1-layer.w);
    layer.y = clamp(drag.startY+y*sample,0,1-layer.h);
    syncInspector();
  }
  scheduleRender();
});

function endDrag(event) {
  if (!drag || event.pointerId !== drag.pointer) return;
  if (drag.kind==='layer' && drag.moved && drag.layer.snapped) {
    snapBounds(drag.layer,true);
    syncInspector();
  }
  if (drag.previous && drag.moved) checkpoint(drag.previous);
  drag = null;
  scheduleRender();
  stage.classList.remove('dragging');
}
for (const type of ['pointerup','pointercancel','lostpointercapture']) stage.addEventListener(type,endDrag);
stage.addEventListener('wheel',event => {
  if (display) return;
  event.preventDefault();
  project.view.zoom = clamp(project.view.zoom*Math.exp(-event.deltaY*.001),.25,4);
  scheduleRender();
},{passive:false});

function setDisplay(enabled) {
  display = enabled;
  document.body.classList.toggle('display',enabled);
  syncReference();
  render();
  byId(enabled ? 'return' : 'play').focus({preventScroll:true});
}

bind('play','click',async () => {
  setDisplay(true);
  enteredFullscreen = false;
  try {
    await stage.requestFullscreen();
    enteredFullscreen = document.fullscreenElement === stage;
  } catch {
    byId('return').title = 'Browser fullscreen is unavailable in this window.';
  }
});
async function editMode() {
  setDisplay(false);
  if (document.fullscreenElement === stage) await document.exitFullscreen().catch(() => {});
  enteredFullscreen = false;
}
bind('return','click',editMode);
document.addEventListener('fullscreenchange',() => {
  if (display && enteredFullscreen && document.fullscreenElement !== stage) setDisplay(false);
  scheduleRender();
});

async function listCameras() {
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
  const options = byId('cameras');
  options.replaceChildren(new Option('Default camera',''));
  (devices || []).filter(device => device.kind === 'videoinput' && device.deviceId).forEach((device,index) => {
    options.add(new Option(device.label || 'Camera '+(index+1),device.deviceId));
  });
  if ([...options.options].some(option => option.value === project.reference.deviceId)) options.value = project.reference.deviceId;
}

function stopCamera() {
  cameraRequest++;
  cameraPending = false;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  camera.srcObject = null;
  cameraOverlay.srcObject = null;
  syncReference();
}

async function enableCamera(deviceId) {
  const message = byId('cam-message');
  if (!navigator.mediaDevices?.getUserMedia) {
    message.textContent = 'Camera access requires a supported browser on HTTPS or localhost.';
    return;
  }
  const request = ++cameraRequest;
  cameraPending = true;
  message.textContent = '';
  syncReference();
  try {
    const next = await navigator.mediaDevices.getUserMedia({audio:false,video:deviceId ? {deviceId:{exact:deviceId}} : true});
    if (request !== cameraRequest) {
      next.getTracks().forEach(track => track.stop());
      return;
    }
    stream?.getTracks().forEach(track => track.stop());
    stream = next;
    project.reference.type = 'camera';
    project.reference.deviceId = next.getVideoTracks()[0]?.getSettings().deviceId || deviceId;
    camera.srcObject = next;
    cameraOverlay.srcObject = next;
    next.getVideoTracks()[0]?.addEventListener('ended',() => {
      if (stream !== next) return;
      stopCamera();
      message.textContent = 'Camera disconnected.';
      listCameras();
    });
    await listCameras();
  } catch (error) {
    if (request === cameraRequest) {
      message.textContent = error.name === 'NotAllowedError' ? 'Allow camera access in this tab to use a live reference.' :
        error.name === 'NotFoundError' || error.name === 'OverconstrainedError' ? 'The selected camera is unavailable. Try Default camera.' :
        'The camera could not start. Check whether another app is using it.';
      await listCameras();
    }
  } finally {
    if (request === cameraRequest) {
      cameraPending = false;
      syncReference();
    }
  }
}
bind('cam-toggle','click',() => stream ? stopCamera() : enableCamera(byId('cameras').value));
bind('cameras','change',event => {
  const deviceId = event.target.value;
  if (stream) enableCamera(deviceId);
  else project.reference.deviceId = deviceId;
});
bind('image-toggle','click',() => byId('image-file').click());
const maxImageSize = 8*1024*1024;
function validImage(value) {
  return typeof value === 'string' && value.length <= Math.ceil(maxImageSize*4/3)+100
    && /^data:image\/(png|jpeg|webp|gif|avif);base64,[a-z0-9+/]+={0,2}$/i.test(value);
}
bind('image-file','change',async event => {
  const input = event.target;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  if (file.size > maxImageSize) { flash('Choose a reference image up to 8 MB.'); return; }
  try {
    const data = await new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    if (!validImage(data)) throw new Error('Invalid image.');
    const img = new Image();
    img.src = data;
    await img.decode();
    stopCamera();
    byId('cam-message').textContent = '';
    change(() => {
      Object.assign(project.reference,{type:'image',image:data,name:file.name.slice(0,180),overlay:true,placement:'behind'});
    });
    flash('Reference image loaded.');
  } catch {
    flash('Choose a readable PNG, JPEG, WebP, GIF, or AVIF image.');
  }
});
bind('overlay-cam','change',event => {
  project.reference.overlay = event.target.checked;
  syncReference();
});
bind('reference-placement','change',event => {
  project.reference.placement = event.target.value;
  syncReference();
});
bind('camera-opacity','input',event => {
  project.reference.opacity = event.target.valueAsNumber;
  syncReference();
});
navigator.mediaDevices?.addEventListener('devicechange',listCameras);

function parseProject(text) {
  const data = JSON.parse(text);
  const check = (test,message) => { if (!test) throw new Error(message); };
  const numeric = (value,min,max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  const integer = (value,min,max) => Number.isInteger(value) && numeric(value,min,max);
  check(data?.version === 1,'This JSON is not a supported Plane Mapper project.');
  const {width,height,cols,rows} = data;
  check(integer(width,64,8192) && integer(height,64,8192) && integer(cols,1,24) && integer(rows,1,24),'The output dimensions or mesh size are invalid.');
  const {nodes,layers} = data;
  check(Array.isArray(nodes) && nodes.length === (cols+1)*(rows+1),'The mesh node count does not match the grid.');
  const limit = 8*Math.max(width,height);
  check(nodes.every(node => node && axes.every(axis => numeric(node[axis],-limit,limit))),'The project contains an invalid mesh offset.');
  check(Array.isArray(layers) && layers.length <= 24,'The layer list is invalid.');
  const ids = new Set();
  const importedLayers = layers.map(layer => {
    check(layer && typeof layer.id === 'string' && layer.id.length <= 140 && !ids.has(layer.id) &&
      typeof layer.name === 'string' && layer.name.length <= 80 && typeof layer.url === 'string' &&
      typeof layer.visible === 'boolean' && ['', 'wave','spectrum'].includes(layer.demo),'A source layer is invalid.');
    check(numeric(layer.x,0,1) && numeric(layer.y,0,1) && numeric(layer.w,.004999,1) && numeric(layer.h,.004999,1) &&
      layer.x+layer.w <= 1.000001 && layer.y+layer.h <= 1.000001,'A source lies outside the mesh.');
    ids.add(layer.id);
    const steps = layer.steps ?? 1;
    check([1,2,4].includes(steps),'Invalid iframe subdivisions.');
    const mesh = layer.mesh;
    if (mesh) {
      const validAxis = values => Array.isArray(values) && values.length>=2 && values.length<=97 &&
        values[0]===0 && Math.abs(values.at(-1)-1)<1e-8 && values.every((t,i)=>numeric(t,0,1) && (!i || t>values[i-1]));
      check(validAxis(mesh.us) && validAxis(mesh.vs) && Array.isArray(mesh.nodes) &&
        mesh.nodes.length===mesh.us.length*mesh.vs.length && mesh.nodes.every(n=>n && axes.every(k=>numeric(n[k],-limit,limit))),'Invalid iframe mesh.');
    }
    return {steps,mesh,mode:['native','canvas','mesh'].includes(layer.mode) ? layer.mode : 'mesh',tabOnly:layer.tabOnly===true,tiles:layer.tiles===true,snapped:layer.snapped===true,id:layer.id,name:layer.name,demo:layer.demo,url:embedUrl(layer.url),visible:layer.visible,x:layer.x,y:layer.y,w:layer.w,h:layer.h};
  });
  const r = data.reference;
  check(r && ['image','camera'].includes(r.type) && typeof r.deviceId === 'string' && r.deviceId.length <= 512 &&
    typeof r.name === 'string' && r.name.length <= 180 && typeof r.overlay === 'boolean' && numeric(r.opacity,0,1) &&
    (r.image === '' || validImage(r.image)) && (r.type !== 'image' || !!r.image),'The alignment reference settings are invalid.');
  const v = data.view;
  check(v && Number.isFinite(v.yaw) && Number.isFinite(v.pitch) && ['roll','panX','panY'].every(key => Number.isFinite(v[key] ?? 0)) && numeric(v.zoom,.25,4) && typeof v.grid === 'boolean','The viewport settings are invalid.');
  return {version:1,width,height,cols,rows,nodes:nodes.map(({x,y,z}) => ({x,y,z})),layers:importedLayers,
    reference:{type:r.type,deviceId:r.deviceId,name:r.name,overlay:r.overlay,opacity:r.opacity,image:r.image,placement:r.placement === 'behind' ? 'behind' : 'above'},
    view:{yaw:wrap(v.yaw),pitch:wrap(v.pitch),roll:wrap(v.roll ?? 0),panX:v.panX ?? 0,panY:v.panY ?? 0,zoom:v.zoom,grid:v.grid}};
}

bind('open','click',() => byId('file').click());
bind('file','change',async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 48*1024*1024) throw new Error('The JSON project exceeds 48 MB.');
    const next = parseProject(await file.text());
    stopCamera();
    pendingShare=null;
    frames.forEach(stopSource);
    byId('cam-message').textContent = '';
    surfaceNode = 0;
    activeLayer = next.layers.at(-1)?.id;
    change(() => { project = next; });
    flash('Project loaded.');
  } catch (error) {
    flash('Could not open project. '+(error instanceof SyntaxError ? 'The file is not valid JSON.' : error.message));
  }
});
bind('save','click',async () => {
  const blob = new Blob([JSON.stringify(project)+'\n'],{type:'application/json'});
  if (window.showSaveFilePicker) {
    try {
      const file = await window.showSaveFilePicker({suggestedName:'plane-mapper-project.json',
        types:[{description:'Plane Mapper project',accept:{'application/json':['.json']}}]});
      const writer = await file.createWritable();
      await writer.write(blob);
      await writer.close();
      flash('Project saved.');
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'plane-mapper-project.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),10000);
  flash('Project downloaded.');
});

document.addEventListener('keydown',event => {
  if (display) {
    if (event.key === 'Escape' && !document.fullscreenElement) editMode();
    return;
  }
  if (event.target.matches('input,textarea,select,[contenteditable]')) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && ['z','y'].includes(key)) {
    event.preventDefault();
    stepHistory(key === 'y' || event.shiftKey);
  } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    const buttons = {v:'node-tool',l:'layer-tool',o:'orbit-tool'};
    if (buttons[key]) byId(buttons[key]).click();
  }
});

function loadFivePlayerDemo() {
  const sources = [
    ['Tokyo Night & Light', '7A4Mgnr4ViU', 0, 0, 3, 1],
    ['Earth from space', 'CyHiMORy9tU', 3, 0, 3, -1],
    ['Northern lights', 'FcfWsj9OnsI', 0, 1, 2, 1],
    ['Paint in slow motion', 'V3bAOhEwIws', 2, 1, 2, 0],
    ['Moon in 4K', 'nr5Pj6GQL2o', 4, 1, 2, -1]
  ];
  project.rows = 2;
  project.nodes = makeNodes(project.cols, project.rows);
  project.layers = sources.map(([name, id, column, row, span, slope]) => {
    const layer = initialLayer(id, name, '', column / project.cols, row * .56,
      span / project.cols, row ? .44 : .54);
    layer.url = 'https://www.youtube.com/embed/' + id + '?playsinline=1&rel=0';
    layer.mode = 'native';
    const mesh = layerMesh(layer);
    mesh.nodes.forEach((node, index) => {
      const u = mesh.us[index % mesh.us.length];
      const v = mesh.vs[Math.floor(index / mesh.us.length)];
      node.x = Math.round((1 - 2 * u) * 10);
      node.y = Math.round((1 - 2 * v) * (12 + 34 * (.5 - u) * slope));
    });
    return layer;
  });
  activeLayer = project.layers[0].id;
}

const example=new URLSearchParams(location.search).get('demo');
if(example==='five') loadFivePlayerDemo();
if(example==='p5fun') {
  const layer=initialLayer('p5fun','p5Fun','',0,0,1,1);
  layer.mode='canvas';
  layer.url=embedUrl('p5fun');
  project.layers=[layer];
  activeLayer=layer.id;
  panel='layer';
}

new ResizeObserver(scheduleRender).observe(stage);
window.addEventListener('pagehide',event => { if (!event.persisted) {stopCamera();frames.forEach(stopSource);} });
listCameras();
setTool('nodes');
refresh();
