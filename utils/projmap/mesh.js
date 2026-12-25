// Each axis contains the source edges and all crossed surface grid lines.
function cuts(start,size,count,steps) {
  const values = [0];
  for (let i=1;i<count;i++) {
    const t = (i/count-start)/size;
    if (t>1e-6 && t<1-1e-6) values.push(t);
  }
  values.push(1);
  const result = [0];
  for (let i=1;i<values.length;i++) {
    for (let j=1;j<=steps;j++) result.push(values[i-1]+(values[i]-values[i-1])*j/steps);
  }
  return result;
}

function interval(values,t) {
  const end = Math.max(1,values.findIndex(value => value>=t-1e-9));
  return [end-1,clamp((t-values[end-1])/(values[end]-values[end-1]),0,1)];
}

function sampleOffset(mesh,u,v) {
  if (!mesh) return {x:0,y:0,z:0};
  const [x,a] = interval(mesh.us,u), [y,b] = interval(mesh.vs,v);
  const stride = mesh.us.length, i = y*stride+x;
  const result = {};
  for (const key of axes) {
    const at = j => mesh.nodes[j][key]*(1-a)+mesh.nodes[j+1][key]*a;
    result[key] = at(i)*(1-b)+at(i+stride)*b;
  }
  return result;
}

function layerMesh(layer) {
  const old = layer.mesh;
  const steps = layer.steps || 1;
  const us = cuts(layer.x,layer.w,project.cols,steps);
  const vs = cuts(layer.y,layer.h,project.rows,steps);
  const same = (a,b) => a.length===b.length && a.every((value,i)=>Math.abs(value-b[i])<1e-8);
  if (old && same(old.us,us) && same(old.vs,vs)) return old;
  layer.mesh = {us,vs,nodes:vs.flatMap(v=>us.map(u=>sampleOffset(old,u,v)))};
  return layer.mesh;
}

function basePoint(layer,i) {
  const {us,vs} = layer.mesh;
  return point(layer.x+us[i%us.length]*layer.w,layer.y+vs[Math.floor(i/us.length)]*layer.h);
}

function layerPoint(layer,i) {
  const p = basePoint(layer,i);
  for (const key of axes) p[key]+=layer.mesh.nodes[i][key];
  return p;
}

function geometry(layer) {
  const {us,vs,nodes} = layerMesh(layer);
  const cols = us.length-1, rows = vs.length-1, stride = cols+1;
  const points = nodes.map((_,i)=>({...screen(layerPoint(layer,i)),u:us[i%stride],v:vs[Math.floor(i/stride)]}));
  const corners = [0,cols,points.length-1,rows*stride];
  const border = points.slice(0,stride);
  for(let i=1;i<rows;i++) border.push(points[i*stride+cols]);
  border.push(...points.slice(-stride).reverse());
  for(let i=rows-1;i>0;i--) border.push(points[i*stride]);
  return {points,corners,border,cols,rows,stride};
}

// A displacement filter samples one live iframe, keeping video, animation and page
// state shared by every triangle without reading cross-origin source pixels.
let filterCount = 0;
function makeFilter(slot) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg');
  svg.setAttribute('width',0);
  svg.setAttribute('height',0);
  svg.style.position='absolute';
  const id = 'mesh-filter-'+(++filterCount);
  svg.innerHTML = '<defs><filter id="'+id+'" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feImage crossorigin="anonymous" x="0%" y="0%" width="100%" height="100%" preserveAspectRatio="none" result="field"/><feDisplacementMap in="SourceGraphic" in2="field" xChannelSelector="R" yChannelSelector="G"/></filter></defs>';
  byId('projection').append(svg);
  Object.assign(slot,{svg,id,image:svg.querySelector('feImage'),displace:svg.querySelector('feDisplacementMap')});
}

function rasterTriangle(data,width,height,a,b,c,scale) {
  const det = (b.y-c.y)*(a.x-c.x)+(c.x-b.x)*(a.y-c.y);
  if (Math.abs(det)<1e-8) return;
  const x0=Math.max(0,Math.floor(Math.min(a.x,b.x,c.x)));
  const x1=Math.min(width,Math.ceil(Math.max(a.x,b.x,c.x)));
  const y0=Math.max(0,Math.floor(Math.min(a.y,b.y,c.y)));
  const y1=Math.min(height,Math.ceil(Math.max(a.y,b.y,c.y)));
  for(let y=y0;y<y1;y++) {
    for(let x=x0;x<x1;x++) {
      const dx=x+.5-c.x, dy=y+.5-c.y;
      const u=((b.y-c.y)*dx+(c.x-b.x)*dy)/det;
      const v=((c.y-a.y)*dx+(a.x-c.x)*dy)/det;
      const w=1-u-v;
      if(Math.min(u,v,w)<-1e-6) continue;
      const i=4*(y*width+x);
      data[i]=127.5+scale*(u*a.dx+v*b.dx+w*c.dx);
      data[i+1]=127.5+scale*(u*a.dy+v*b.dy+w*c.dy);
      data[i+3]=255;
    }
  }
}

function mapFrame(slot,mesh,width,height) {
  const {points,corners,border,stride,rows,cols}=mesh;
  const {element,wrapper}=slot;
  const matrix=homography(corners.map(i=>points[i]),width,height);
  const mapped=points.map(p=>{
    const x=p.u*width,y=p.v*height;
    const divisor=matrix ? matrix[3]*x+matrix[7]*y+1 : 1;
    const sx=matrix ? (matrix[0]*x+matrix[4]*y+matrix[12])/divisor : p.u*view.width;
    const sy=matrix ? (matrix[1]*x+matrix[5]*y+matrix[13])/divisor : p.v*view.height;
    return {...p,dx:sx-p.x,dy:sy-p.y};
  });
  const max=Math.max(...mapped.map(p=>Math.max(Math.abs(p.dx),Math.abs(p.dy))));
  element.style.transform=matrix ? 'matrix3d('+matrix.join(',')+')' : 'scale('+view.width/width+','+view.height/height+')';
  if(max<.05 && matrix) {
    wrapper.style.filter='none';
    wrapper.style.clipPath='none';
    slot.signature=null;
    return;
  }
  const resolution=Math.min(1,(drag ? 480 : 1600)/Math.max(view.width,view.height));
  const fieldWidth=Math.max(1,Math.round(view.width*resolution));
  const fieldHeight=Math.max(1,Math.round(view.height*resolution));
  const signature=[view.width,view.height,fieldWidth,stride,...mapped.flatMap(p=>[p.x,p.y,p.dx,p.dy])].join(',');
  if(slot.signature===signature) return;
  slot.signature=signature;
  if(!slot.svg) makeFilter(slot);
  const field=document.createElement('canvas');
  field.width=fieldWidth;
  field.height=fieldHeight;
  const ctx=field.getContext('2d');
  const pixels=ctx.createImageData(fieldWidth,fieldHeight);
  const vertices=mapped.map(p=>({...p,x:p.x*fieldWidth/view.width,y:p.y*fieldHeight/view.height}));
  const scale=255/(2*max);
  for(let row=0;row<rows;row++) {
    for(let col=0;col<cols;col++) {
      const i=row*stride+col;
      const a=vertices[i],b=vertices[i+1],c=vertices[i+stride+1],d=vertices[i+stride];
      rasterTriangle(pixels.data,fieldWidth,fieldHeight,a,b,c,scale);
      rasterTriangle(pixels.data,fieldWidth,fieldHeight,a,c,d,scale);
    }
  }
  ctx.putImageData(pixels,0,0);
  slot.image.setAttribute('href',field.toDataURL());
  slot.displace.setAttribute('scale',2*max);
  wrapper.style.filter='url(#'+slot.id+')';
  wrapper.style.clipPath='polygon('+border.map(p=>p.x+'px '+p.y+'px').join(',')+')';
}

// Compatibility for browsers that composite external frames outside SVG filters.
// Each child sees the complete page layout. Clip it to one cell before projection.
function clearTiles(slot) {
  for(const tile of slot.tiles || []) tile.remove();
  slot.tiles=[];
  slot.element.style.clipPath='';
}

function tileFrame(slot,mesh,width,height) {
  const {points,stride,rows,cols}=mesh;
  slot.wrapper.style.filter='none';
  slot.wrapper.style.clipPath='none';
  slot.signature=null;
  const tiles=slot.tiles ??= [];
  const count=rows*cols;
  while(tiles.length>count-1) tiles.pop().remove();
  while(tiles.length<count-1) {
    const tile=slot.element.cloneNode(false);
    tile.removeAttribute('allow');
    tile.setAttribute('allow','autoplay \'none\'');
    slot.wrapper.append(tile);
    tiles.push(tile);
  }
  for(let i=0;i<count;i++) {
    const element=i===0 ? slot.element : tiles[i-1];
    const index=i+Math.floor(i/cols);
    const a=points[index],b=points[index+1],c=points[index+stride+1],d=points[index+stride];
    const matrix=homography([a,b,c,d],(b.u-a.u)*width,(d.v-a.v)*height);
    element.inert=!display || !matrix;
    element.style.display=matrix ? 'block' : 'none';
    if(!matrix) continue;
    element.style.width=width+'px';
    element.style.height=height+'px';
    element.style.clipPath='inset('+[a.v,1-b.u,1-d.v,a.u].map(t=>100*t+'%').join(' ')+')';
    element.style.transform='matrix3d('+matrix.join(',')+') translate('+
      (-a.u*width)+'px,'+(-a.v*height)+'px)';
  }
}
