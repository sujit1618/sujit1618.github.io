// Positions and UVs update only on geometry changes. Every face samples the
// same video frame, including when the mesh folds over itself.
function faces(mesh) {
  const indices=[];
  for(let y=0;y<mesh.rows;y++) {
    for(let x=0;x<mesh.cols;x++) {
      const a=y*mesh.stride+x, b=a+1, d=a+mesh.stride, c=d+1;
      indices.push(a,b,c,a,c,d);
    }
  }
  return new Uint16Array(indices);
}

function gpuRenderer(canvas,gl) {
  const program=gl.createProgram();
  function shader(type,source) {
    const part=gl.createShader(type);
    gl.shaderSource(part,source);
    gl.compileShader(part);
    gl.attachShader(program,part);
    gl.deleteShader(part);
  }
  shader(gl.VERTEX_SHADER,`
    attribute vec3 position;
    attribute vec2 uv;
    varying vec2 texCoord;
    void main(){
      float w=position.z;
      gl_Position=vec4(position.xy*w,w-0.25,w);
      texCoord=uv;
    }`);
  shader(gl.FRAGMENT_SHADER,`
    precision mediump float;
    uniform sampler2D frame;
    varying vec2 texCoord;
    void main(){ gl_FragColor=texture2D(frame,texCoord); }`);
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error('Shader setup failed');
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
  for(const [name,size,offset] of [['position',3,0],['uv',2,12]]) {
    const location=gl.getAttribLocation(program,name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location,size,gl.FLOAT,false,20,offset);
  }
  gl.enable(gl.DEPTH_TEST);
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  let count=0;
  return {
    update(mesh,width,height) {
      const data=new Float32Array(mesh.points.flatMap(p=>[2*p.x/width-1,1-2*p.y/height,p.w,p.u,p.v]));
      const indices=faces(mesh);
      count=indices.length;
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.DYNAMIC_DRAW);
    },
    draw(source) {
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,0);
    },
    dispose(){gl.getExtension('WEBGL_lose_context')?.loseContext();}
  };
}

// Software fallback for browsers with hardware acceleration disabled.
function softwareRenderer(canvas) {
  const ctx=canvas.getContext('2d');
  let triangles=[],scaleX,scaleY;
  return {
    update(mesh,width,height) {
      scaleX=canvas.width/width;
      scaleY=canvas.height/height;
      triangles=[];
      const indices=faces(mesh);
      for(let i=0;i<indices.length;i+=3) {
        const [a,b,c]=Array.from(indices.subarray(i,i+3),j=>mesh.points[j]);
        const u=b.u-a.u,v=b.v-a.v,s=c.u-a.u,t=c.v-a.v;
        const det=u*t-v*s;
        const x=((b.x-a.x)*t-(c.x-a.x)*v)/det;
        const y=((b.y-a.y)*t-(c.y-a.y)*v)/det;
        const z=((c.x-a.x)*u-(b.x-a.x)*s)/det;
        const w=((c.y-a.y)*u-(b.y-a.y)*s)/det;
        triangles.push({a,b,c,x,y,z,w,depth:a.w+b.w+c.w});
      }
      triangles.sort((a,b)=>b.depth-a.depth);
    },
    draw(source) {
      ctx.resetTransform();
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.scale(scaleX,scaleY);
      for(const {a,b,c,x,y,z,w} of triangles) {
        ctx.save();
        ctx.beginPath();
        const cx=(a.x+b.x+c.x)/3,cy=(a.y+b.y+c.y)/3;
        for(const p of [a,b,c]) {
          const factor=.55/Math.max(1,Math.hypot(p.x-cx,p.y-cy));
          ctx.lineTo(p.x+(p.x-cx)*factor,p.y+(p.y-cy)*factor);
        }
        ctx.closePath();
        ctx.clip();
        ctx.transform(x,y,z,w,a.x-x*a.u-z*a.v,a.y-y*a.u-w*a.v);
        ctx.drawImage(source,0,0,1,1);
        ctx.restore();
      }
    },
    dispose(){}
  };
}

function removeTexture(slot) {
  if(!slot.output) return;
  cancelAnimationFrame(slot.animation);
  slot.renderer.dispose();
  slot.output.remove();
  slot.output=null;
  slot.element.style.opacity='';
  slot.element.style.pointerEvents='';
}

function projectTexture(slot,mesh,source) {
  if(!slot.output) {
    clearTiles(slot);
    slot.wrapper.style.filter='none';
    slot.wrapper.style.clipPath='none';
    slot.signature=null;
    const canvas=document.createElement('canvas');
    canvas.className='texture-output';
    let renderer;
    try {
      const gl=canvas.getContext('webgl',{alpha:true,depth:true,antialias:true});
      if(gl) renderer=gpuRenderer(canvas,gl);
    } catch {}
    slot.software=!renderer;
    slot.output=renderer ? canvas : document.createElement('canvas');
    slot.output.className='texture-output';
    slot.renderer=renderer || softwareRenderer(slot.output);
    slot.wrapper.append(slot.output);
    slot.element.style.opacity='0';
    slot.element.style.pointerEvents='none';
    slot.element.style.transform='scale(.1)';
    slot.element.inert=true;
    const draw=()=>{
      if(!slot.output) return;
      if(slot.wrapper.style.visibility!=='hidden' && slot.source &&
        (slot.source instanceof ImageBitmap || slot.source.tagName==='CANVAS' ? slot.source.width>0 : slot.source.readyState>=2)) {
        slot.renderer.draw(slot.source);
      }
      slot.animation=requestAnimationFrame(draw);
    };
    slot.animation=requestAnimationFrame(draw);
  }
  slot.source=source;
  const ratio=Math.min(devicePixelRatio || 1,2);
  const width=Math.round(view.width*ratio),height=Math.round(view.height*ratio);
  if(slot.output.width!==width || slot.output.height!==height) {
    slot.output.width=width;
    slot.output.height=height;
  }
  slot.renderer.update(mesh,view.width,view.height);
}

function stopSource(slot) {
  detachAdapter(slot);
  slot.player?.close();
  slot.player=null;
  if(pendingShare && pendingShare===slot.request) pendingShare=null;
  slot.request=null;
  if(slot.video) {
    slot.video.srcObject?.getTracks().forEach(track=>track.stop());
    slot.video.srcObject=null;
    slot.video=null;
    if(slot.resumeUrl) {
      slot.element.src=slot.resumeUrl;
      slot.resumeUrl=null;
    }
  }
  removeTexture(slot);
  slot.source=null;
}

const tabLimit=10;
let pendingShare=null;

function liveLayers() {
  return project.layers.filter(layer=>frames.get(layer.id)?.video);
}

function newTabLayer() {
  const count=liveLayers().length;
  let number=1;
  while(project.layers.some(layer=>layer.name==='Tab '+number)) number++;
  const layer=initialLayer(crypto.randomUUID(),'Tab '+number,'',.05+(count%4)*.14,.05+Math.floor(count/4)*.21,.48,.48);
  layer.tabOnly=true;
  activeLayer=layer.id;
  panel='layer';
  frameMode='bounds';
  setTool('layers');
  change(()=>project.layers.push(layer));
  return layer;
}

async function shareSource(layer) {
  let slot=layer && frames.get(layer.id);
  if(slot?.video) {
    stopSource(slot);
    refresh();
    return;
  }
  if(pendingShare || liveLayers().length>=tabLimit) return;
  if(!navigator.mediaDevices?.getDisplayMedia) {
    flash('Tab sharing requires a desktop browser such as Chrome or Edge.');
    return;
  }
  const request=Symbol();
  pendingShare=request;
  if(slot) slot.request=request;
  let media;
  try {
    const picker=navigator.mediaDevices.getDisplayMedia({
      video:{displaySurface:'browser'},audio:false,selfBrowserSurface:'exclude',
      monitorTypeSurfaces:'exclude',surfaceSwitching:'exclude'
    });
    renderSources();
    syncInspector();
    media=await picker;
    if(pendingShare!==request) return;
    const track=media.getVideoTracks()[0];
    const video=document.createElement('video');
    video.muted=true;
    video.playsInline=true;
    video.srcObject=media;
    await video.play();
    if(pendingShare!==request || track.readyState==='ended') return;
    if(!slot) {
      if(project.layers.length>=24) {
        flash('Remove a layer to make room for another tab.');
        return;
      }
      layer=newTabLayer();
      slot=frames.get(layer.id);
    }
    clearTiles(slot);
    if(layer.url) {
      slot.resumeUrl=layer.url;
      slot.element.src='about:blank';
    }
    slot.video=video;
    media=null;
    track.onended=()=>{
      if(slot.video!==video) return;
      stopSource(slot);
      refresh();
    };
    flash(layer.name+' connected. '+liveLayers().length+' of '+tabLimit+' tabs live.');
  } catch(error) {
    if(pendingShare===request) flash(error.name==='NotAllowedError' ? 'Tab sharing was cancelled or blocked.' : 'Could not start the shared tab. Try Chrome or Edge on desktop.');
  } finally {
    media?.getTracks().forEach(track=>track.stop());
    if(slot?.request===request) slot.request=null;
    if(pendingShare===request) {
      pendingShare=null;
      refresh();
    }
  }
}
