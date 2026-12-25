// Use the same triangle order, depth and perspective as texture.js.
function meshHit(mesh,x,y,software=false) {
  let hit=null;
  const {points,indices}=mesh;
  for(let i=0;i<indices.length;i+=3) {
    const a=points[indices[i]],b=points[indices[i+1]],c=points[indices[i+2]];
    const det=(b.y-c.y)*(a.x-c.x)+(c.x-b.x)*(a.y-c.y);
    if(Math.abs(det)<1e-7) continue;
    let p=((b.y-c.y)*(x-c.x)+(c.x-b.x)*(y-c.y))/det;
    let q=((c.y-a.y)*(x-c.x)+(a.x-c.x)*(y-c.y))/det;
    let r=1-p-q;
    if(Math.min(p,q,r)<-1e-6) continue;
    if(!software) {p/=a.w;q/=b.w;r/=c.w;}
    const weight=p+q+r;
    const depth=software ? (a.w+b.w+c.w)/3 : 1/weight;
    if(hit && hit.depth<depth) continue;
    hit={u:(a.u*p+b.u*q+c.u*r)/weight,v:(a.v*p+b.v*q+c.v*r)/weight,depth};
  }
  return hit;
}

function interactiveMode(layer) {
  return layer.mode || (layer.tiles ? 'mesh' : layer.url ? 'native' : 'mesh');
}

function detachAdapter(slot) {
  slot.port?.close();
  slot.port=null;
  slot.bitmap?.close();
  slot.bitmap=null;
  slot.adapterKey=null;
}

function connectAdapter(layer,slot) {
  if(!layer.url || interactiveMode(layer)!=='canvas' || slot.video) {
    if(slot.port) detachAdapter(slot);
    return;
  }
  if(slot.adapterKey===layer.url) return;
  detachAdapter(slot);
  slot.adapterKey=layer.url;
  // Same-site sketches can opt into the adapter at runtime without editing their files.
  const doc=slot.element.contentDocument;
  if(new URL(layer.url).origin===location.origin && doc && doc.URL!=='about:blank' &&
      !doc.querySelector('script[src*="canvas-adapter.js"]')) {
    const script=doc.createElement('script');
    script.src=new URL('canvas-adapter.js',location.href).href;
    script.onload=()=>{
      if(slot.element.contentDocument===doc) {
        slot.adapterKey=null;
        scheduleRender();
      }
    };
    doc.head.append(script);
    return;
  }
  const {port1,port2}=new MessageChannel();
  slot.port=port1;
  port1.onmessage=({data})=>{
    if(!(data instanceof ImageBitmap)) return;
    if(slot.port!==port1){data.close();return;}
    const first=!slot.bitmap;
    slot.bitmap?.close();
    slot.bitmap=data;
    slot.source=data;
    if(first) {
      scheduleRender();
      if(activeLayer===layer.id) syncInspector();
    }
    port1.postMessage('next');
  };
  slot.element.contentWindow.postMessage({type:'plane-mapper-connect'},new URL(layer.url).origin,[port2]);
}

function nativeFrame(slot,mesh,width,height) {
  if(slot.tiles?.length) clearTiles(slot);
  slot.wrapper.style.filter='none';
  slot.wrapper.style.clipPath='none';
  slot.signature=null;
  const matrix=homography(mesh.corners.map(i=>mesh.points[i]),width,height);
  slot.element.style.display=matrix?'block':'none';
  slot.element.style.clipPath='';
  slot.element.style.transform=matrix?'matrix3d('+matrix.join(',')+')':'none';
}

function projectionInput(slot,mesh,layer) {
  const canvas=slot.output;
  const adapter=!!slot.bitmap;
  const demo=!layer.url && layer.demo && !slot.video;
  const player=slot.video && slot.player;
  const enabled=display && (adapter || demo || player);
  canvas.style.pointerEvents=enabled?'auto':'none';
  canvas.style.clipPath='none';
  if(!enabled) return;
  // Limit the input region to this layer, passing empty space to lower layers.
  // Include protruding folds even when they extend outside the outer corners.
  mesh.indices=faces(mesh);
  const triangles=[];
  for(let i=0;i<mesh.indices.length;i+=3) {
    const a=mesh.points[mesh.indices[i]],b=mesh.points[mesh.indices[i+1]],c=mesh.points[mesh.indices[i+2]];
    const clockwise=(b.x-a.x)*(c.y-a.y)>(b.y-a.y)*(c.x-a.x);
    const points=clockwise?[a,b,c]:[a,c,b];
    triangles.push('M'+points.map(p=>p.x+' '+p.y).join('L')+'Z');
  }
  canvas.style.clipPath='path("'+triangles.join('')+'")';
  canvas.style.cursor=player?'pointer':'crosshair';
  canvas.style.touchAction='none';
  const pointers=new Map();
  function send(event) {
    const rect=canvas.getBoundingClientRect();
    const hit=meshHit(mesh,event.clientX-rect.left,event.clientY-rect.top,slot.software);
    const last=pointers.get(event.pointerId);
    const point=hit || last;
    if(!point) return;
    event.preventDefault();
    const {u,v}=point;
    if(event.type==='pointerdown') canvas.setPointerCapture(event.pointerId);
    if(event.type==='pointerdown' || last) pointers.set(event.pointerId,point);
    if(event.type==='pointerup' || event.type==='pointercancel') pointers.delete(event.pointerId);
    if(player && event.type==='click') {
      player.postMessage({action:v>.88?'seek':'toggle',u});
    } else if(demo) {
      slot.element.contentWindow.postMessage({type:event.type,u,v},location.origin);
    } else if(adapter) {
      const {type,pointerId,pointerType,buttons,button,pressure,deltaX,deltaY,deltaMode,shiftKey,altKey,ctrlKey,metaKey}=event;
      slot.port.postMessage({type,u,v,pointerId,pointerType,buttons,button,pressure,deltaX,deltaY,deltaMode,shiftKey,altKey,ctrlKey,metaKey});
    }
  }
  for(const type of ['pointerdown','pointermove','pointerup','pointercancel','click','dblclick','wheel','contextmenu']) canvas['on'+type]=send;
}
