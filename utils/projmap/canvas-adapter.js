// Include this script in the sketch page with data-parent="https://www.sujitjoshi.com".
// Set data-canvas to a CSS selector if the sketch has multiple canvases.
(()=>{
  const config=document.currentScript.dataset;
  const allowed=config.parent || location.origin;
  let port=null;
  window.addEventListener('message',event=>{
    if(event.origin!==allowed || event.source!==parent || event.data?.type!=='plane-mapper-connect' || !event.ports[0]) return;
    port?.close();
    const channel=port=event.ports[0];
    const getCanvas=()=>document.querySelector(config.canvas || 'canvas');
    // The projector owns the real pointer capture. OrbitControls can also
    // request capture during a forwarded event, where the pointer is synthetic.
    function dispatchPointer(canvas,pointer) {
      const names=['setPointerCapture','releasePointerCapture'];
      const descriptors=names.map(name=>Object.getOwnPropertyDescriptor(canvas,name));
      for(const name of names) {
        const original=canvas[name];
        Object.defineProperty(canvas,name,{configurable:true,value(id){
          if(id!==pointer.pointerId) original.call(canvas,id);
        }});
      }
      try {return canvas.dispatchEvent(pointer);}
      finally {
        names.forEach((name,i)=>{
          if(descriptors[i]) Object.defineProperty(canvas,name,descriptors[i]);
          else delete canvas[name];
        });
      }
    }
    let ready=true;
    function sendFrame(){
      if(channel!==port || !ready) return;
      const canvas=getCanvas();
      if(!canvas?.width || !canvas.height) {requestAnimationFrame(sendFrame);return;}
      ready=false;
      createImageBitmap(canvas).then(bitmap=>{
        if(channel!==port) {bitmap.close();return;}
        try {channel.postMessage(bitmap,[bitmap]);}
        catch {bitmap.close();channel.close();}
      }).catch(()=>{ready=true; requestAnimationFrame(sendFrame);});
    }
    channel.onmessage=({data})=>{
      if(data==='next') {ready=true;requestAnimationFrame(sendFrame);return;}
      const canvas=getCanvas();
      if(!canvas || !Number.isFinite(data.u) || !Number.isFinite(data.v)) return;
      const rect=canvas.getBoundingClientRect();
      const init={...data,bubbles:true,cancelable:true,view:window,
        clientX:rect.left+data.u*rect.width,clientY:rect.top+data.v*rect.height};
      if(data.type==='wheel') canvas.dispatchEvent(new WheelEvent('wheel',init));
      else if(['pointerdown','pointermove','pointerup','pointercancel'].includes(data.type)) {
        const pointer=new PointerEvent(data.type,{...init,isPrimary:true});
        if(dispatchPointer(canvas,pointer) && data.type!=='pointercancel') {
          canvas.dispatchEvent(new MouseEvent(data.type.replace('pointer','mouse'),init));
        }
      } else if(['click','dblclick','contextmenu'].includes(data.type)) {
        canvas.dispatchEvent(new MouseEvent(data.type,init));
      }
    };
    requestAnimationFrame(sendFrame);
  });
})();
