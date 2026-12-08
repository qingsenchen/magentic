"use strict";
(() => {
  const el=id=>document.getElementById(id), t=(...a)=>window.StudioI18n.t(...a), layout=window.StudioWorkspaceLayout;
  const canvas=el("imageCanvas"),overlay=el("imageOverlay"),ctx=canvas.getContext("2d"),oc=overlay.getContext("2d"),viewport=el("imageViewport");
  // Some macOS WebViews lack Canvas2D filters. Keep edits/export identical there.
  const nativeFilters=typeof ctx.filter==="string",filteredLayers=new Map();
  const mask=document.createElement("canvas"),mc=mask.getContext("2d");
  const toolNames={move:"移动",select:"矩形选区",brush:"画笔",mask:"重绘蒙版",text:"文字",hand:"抓手"};
  let pid=null,doc=null,revision=0,selected=null,tool="move",zoom=.5,dirty=false,saving=null,timer,version=0,loadVersion=0,loading=false;
  let history=[],historyIndex=-1,gesture=null,selection=null,maskUsed=false,models=[],approval=null,aiBusy=false,aiResult=null,aiTimer=null;
  let activeAI=null,aiClientRequest=null;
  let taskPrompt="";
  const pendingRequests=new Map();
  const cache=new Map();
  const layer=()=>doc?.layers.find(l=>l.id===selected);
  const clone=value=>JSON.parse(JSON.stringify(value));
  const tell=(message,error=false)=>{el("imageStatus").textContent=message;if(error)toast(message,true);};
  const run=fn=>async(...a)=>{try{return await fn(...a);}catch(error){tell(error.message,true);}};
  async function request(path,body,method="POST"){
    const response=await fetch(path,body===undefined?{}:{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const value=await response.json();if(!response.ok)throw Error(t(value.error||"请求失败"));return value;
  }
  function base(type,name,width,height,x=0,y=0){return {id:crypto.randomUUID(),type,name,visible:true,opacity:1,x,y,width,height,angle:0,flipX:false,flipY:false,brightness:100,contrast:100,saturation:100};}
  function resetMask(){if(!doc)return;mask.width=doc.width;mask.height=doc.height;maskUsed=false;selection=null;drawOverlay();}
  function invalidateApproval(){approval=null;el("imageAIApproval").hidden=true;}
  function commit(){
    if(!doc)return;
    const value=JSON.stringify(doc);if(history[historyIndex]===value){draw();return;}
    history=history.slice(0,historyIndex+1);history.push(value);if(history.length>40)history.shift();historyIndex=history.length-1;
    dirty=true;version++;el("imageSaveStatus").textContent=t("未保存");invalidateApproval();clearTimeout(timer);if(!loading)timer=setTimeout(()=>flush().catch(error=>tell(error.message,true)),800);render();
  }
  async function flush(){
    if(loading)throw Error(t("请等待图片导入完成"));
    clearTimeout(timer);if(saving){await saving;return dirty?flush():undefined;}if(!doc||!dirty)return;
    const identity=pid,currentVersion=version,payload={revision,document:clone(doc)};
    el("imageSaveStatus").textContent=t("正在保存…");
    saving=(async()=>{const value=await request(`/api/projects/${identity}/image-editor`,payload,"PUT");if(pid===identity){revision=value.revision;dirty=version!==currentVersion;el("imageSaveStatus").textContent=t(dirty?"正在保存…":"已保存到本机");}})();
    try{await saving;}catch(error){el("imageSaveStatus").textContent=t("保存失败，编辑仍保留");throw error;}finally{saving=null;}
    if(dirty)return flush();
  }
  async function imageFor(fileId,identity=pid){
    const key=identity+":"+fileId;if(cache.has(key))return cache.get(key);
    const promise=new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>{cache.delete(key);reject(Error(t("图片加载失败")));};image.src=`/api/projects/${identity}/image-editor/files/${fileId}`;});cache.set(key,promise);return promise;
  }
  const decoded=new Map();
  async function loadImages(){
    const identity=pid,token=loadVersion;
    await Promise.all(doc.layers.filter(l=>l.type==="image").map(async l=>{const image=await imageFor(l.file_id,identity);if(pid===identity&&token===loadVersion)decoded.set(l.file_id,image);}));
  }
  function paintLayer(context,l,unfiltered=false){
    if(!l.visible||l.opacity===0)return;
    if(!nativeFilters&&!unfiltered&&(l.brightness!==100||l.contrast!==100||l.saturation!==100)){
      const key=doc.width+"x"+doc.height+JSON.stringify(l);let cached=filteredLayers.get(l.id);
      if(!cached||cached.key!==key){
        const surface=document.createElement("canvas");surface.width=doc.width;surface.height=doc.height;const target=surface.getContext("2d");
        paintLayer(target,l,true);const pixels=target.getImageData(0,0,surface.width,surface.height),data=pixels.data,b=l.brightness/100,c=l.contrast/100,s=l.saturation/100,offset=128*(1-c);
        for(let index=0;index<data.length;index+=4){if(data[index+3]===0)continue;const r=data[index]*b*c+offset,g=data[index+1]*b*c+offset,blue=data[index+2]*b*c+offset,gray=.213*r+.715*g+.072*blue;data[index]=gray+(r-gray)*s;data[index+1]=gray+(g-gray)*s;data[index+2]=gray+(blue-gray)*s;}
        target.putImageData(pixels,0,0);cached={key,surface};filteredLayers.set(l.id,cached);
        while(filteredLayers.size>2)filteredLayers.delete(filteredLayers.keys().next().value);
      }
      context.drawImage(cached.surface,0,0);return;
    }
    context.save();context.globalAlpha=l.opacity;if(nativeFilters)context.filter=`brightness(${l.brightness}%) contrast(${l.contrast}%) saturate(${l.saturation}%)`;
    context.translate(l.x+l.width/2,l.y+l.height/2);context.rotate(l.angle*Math.PI/180);context.scale(l.flipX?-1:1,l.flipY?-1:1);
    if(l.type==="image"){const image=decoded.get(l.file_id);if(image)context.drawImage(image,-l.width/2,-l.height/2,l.width,l.height);}
    if(l.type==="text"){
      const w=l.sourceWidth||l.width,h=l.sourceHeight||l.height;context.scale(l.width/w,l.height/h);
      context.fillStyle=l.color;context.font=`${l.fontSize}px ${l.font}`;context.textBaseline="top";
      l.text.split("\n").forEach((line,index)=>context.fillText(line,-w/2,-h/2+index*l.fontSize*1.25));
    }
    if(l.type==="paint"){
      const w=l.sourceWidth||l.width,h=l.sourceHeight||l.height;context.scale(l.width/w,l.height/h);
      for(const stroke of l.strokes){
      context.strokeStyle=stroke.color;context.lineWidth=stroke.size;context.lineCap="round";context.lineJoin="round";context.beginPath();
      stroke.points.forEach((p,index)=>{if(index)context.lineTo(p[0]-w/2,p[1]-h/2);else context.moveTo(p[0]-w/2,p[1]-h/2);});
      if(stroke.points.length===1)context.lineTo(stroke.points[0][0]-w/2+.01,stroke.points[0][1]-h/2);
      context.stroke();
    }}
    context.restore();
  }
  function draw(){
    if(!doc)return;
    if(canvas.width!==doc.width||canvas.height!==doc.height){canvas.width=doc.width;canvas.height=doc.height;overlay.width=doc.width;overlay.height=doc.height;}
    ctx.clearRect(0,0,doc.width,doc.height);if(doc.background!=="transparent"){ctx.fillStyle=doc.background;ctx.fillRect(0,0,doc.width,doc.height);}
    for(const l of doc.layers)paintLayer(ctx,l);
    for(const target of [canvas,overlay]){target.style.width=doc.width*zoom+"px";target.style.height=doc.height*zoom+"px";}
    el("imageCanvasSurface").style.width=doc.width*zoom+"px";el("imageCanvasSurface").style.height=doc.height*zoom+"px";
    el("imageDimensions").textContent=`${doc.width} × ${doc.height} px`;el("imageZoom").value=Math.round(zoom*100);drawOverlay();
  }
  function drawOverlay(){
    if(!doc)return;oc.clearRect(0,0,overlay.width,overlay.height);
    if(maskUsed){oc.save();oc.globalAlpha=.35;oc.drawImage(mask,0,0);oc.restore();}
    oc.save();oc.lineWidth=1/zoom;
    if(selection){oc.strokeStyle="#fff";oc.setLineDash([5/zoom,4/zoom]);oc.strokeRect(selection.x,selection.y,selection.width,selection.height);oc.setLineDash([]);}
    const l=layer();if(l&&tool==="move"){oc.translate(l.x+l.width/2,l.y+l.height/2);oc.rotate(l.angle*Math.PI/180);oc.strokeStyle="#9298b5";oc.strokeRect(-l.width/2,-l.height/2,l.width,l.height);}
    oc.restore();
  }
  function props(){
    const l=layer();el("imageNoLayer").hidden=!!l;el("imageLayerProperties").hidden=!l;
    el("imageTextProperties").hidden=l?.type!=="text";if(!l)return;
    document.querySelectorAll("[data-image-property]").forEach(input=>{if(document.activeElement!==input)input.value=input.dataset.imageProperty==="opacity"?Math.round(l.opacity*100):l[input.dataset.imageProperty]??"";});
  }
  function render(){
    draw();props();el("imageUndo").disabled=historyIndex<=0;el("imageRedo").disabled=historyIndex>=history.length-1;
    el("imageDeleteLayer").disabled=!layer();el("imageDuplicateLayer").disabled=!layer()||doc.layers.length>=100;
    const list=el("imageLayerList");list.replaceChildren();
    for(const l of [...doc.layers].reverse()){
      const row=document.createElement("div");row.className="image-layer"+(l.id===selected?" selected":"");row.draggable=true;row.dataset.layerId=l.id;row.dataset.referenceKind="image_layer";row.dataset.referenceId=l.id;
      const eye=document.createElement("button");eye.type="button";eye.className="image-layer-eye";eye.textContent=l.visible?"◉":"○";eye.setAttribute("aria-label",t(l.visible?"隐藏图层":"显示图层"));eye.setAttribute("aria-pressed",String(l.visible));eye.onclick=event=>{event.stopPropagation();l.visible=!l.visible;commit();};
      const name=document.createElement("button");name.type="button";name.className="image-layer-name";name.textContent=l.name;name.onclick=()=>{selected=l.id;render();};
      const up=document.createElement("button");up.type="button";up.textContent="↑";up.title=t("上移图层");up.onclick=()=>{const index=doc.layers.indexOf(l);if(index<doc.layers.length-1){[doc.layers[index],doc.layers[index+1]]=[doc.layers[index+1],doc.layers[index]];commit();}};
      const thumb=document.createElement("span");thumb.className="image-layer-thumbnail";
      if(l.type==="image"){const image=document.createElement("img");image.src=`/api/projects/${pid}/image-editor/files/${l.file_id}`;image.alt="";thumb.append(image);}else thumb.textContent=l.type==="text"?"T":"▧";
      const ref=document.createElement("button");ref.type="button";ref.className="image-reference-handle";ref.dataset.referenceAction="";ref.draggable=false;ref.textContent="↗";ref.title=t("拖入对话或点击引用");ref.setAttribute("aria-label",t("引用到对话"));
      row.append(eye,thumb,name,ref,up);row.ondragstart=event=>{event.dataTransfer.setData("application/x-omni-layer",l.id);event.dataTransfer.effectAllowed="copyMove";};row.ondragover=event=>{if([...event.dataTransfer.types].includes("application/x-omni-layer"))event.preventDefault();};row.ondrop=event=>{event.preventDefault();const id=event.dataTransfer.getData("application/x-omni-layer"),from=doc.layers.findIndex(item=>item.id===id),to=doc.layers.indexOf(l);if(from>=0&&from!==to){const moved=doc.layers.splice(from,1)[0];doc.layers.splice(to,0,moved);commit();}};list.append(row);
    }
    el("imageCrop").disabled=!selection||selection.width<32||selection.height<32;el("imageClearSelection").disabled=!selection&&!maskUsed;
  }
  function fit(){if(!doc||layout.getPage()!=="image")return;zoom=Math.max(.05,Math.min(2,Math.min((viewport.clientWidth-100)/doc.width,(viewport.clientHeight-100)/doc.height)));draw();}
  function setTool(value){tool=value;el("imageToolName").textContent=t(toolNames[tool]);document.querySelectorAll("[data-image-tool]").forEach(b=>{const key=b.dataset.imageTool;b.setAttribute("aria-pressed",String(key===tool));b.setAttribute("aria-label",t(toolNames[key]));b.title=t(toolNames[key])+" · "+({move:"V",select:"M",brush:"B",mask:"Q",text:"T",hand:"H"})[key];});overlay.style.cursor=({move:"move",select:"crosshair",brush:"crosshair",mask:"crosshair",text:"text",hand:"grab"})[tool];drawOverlay();}
  function point(event){const r=overlay.getBoundingClientRect();return [Math.round(Math.max(0,Math.min(doc.width,(event.clientX-r.left)/zoom))*10)/10,Math.round(Math.max(0,Math.min(doc.height,(event.clientY-r.top)/zoom))*10)/10];}
  function hit(p){return [...doc.layers].reverse().find(l=>{if(!l.visible)return false;const a=-l.angle*Math.PI/180,dx=p[0]-l.x-l.width/2,dy=p[1]-l.y-l.height/2;return Math.abs(dx*Math.cos(a)-dy*Math.sin(a))<=l.width/2&&Math.abs(dx*Math.sin(a)+dy*Math.cos(a))<=l.height/2;});}
  function maskLine(from,to){mc.strokeStyle="#5e80dc";mc.lineCap="round";mc.lineJoin="round";mc.lineWidth=Number(el("imageBrushSize").value)||24;mc.beginPath();mc.moveTo(...from);mc.lineTo(to[0]+.01,to[1]);mc.stroke();maskUsed=true;invalidateApproval();drawOverlay();}
  overlay.addEventListener("pointerdown",event=>{
    if(event.button!==0||!doc||loading)return;const p=point(event);overlay.setPointerCapture(event.pointerId);event.preventDefault();
    if(tool==="hand"){gesture={tool,x:event.clientX,y:event.clientY,scrollX:viewport.scrollLeft,scrollY:viewport.scrollTop};return;}
    if(tool==="move"){const l=hit(p);if(l)selected=l.id;gesture=l?{tool,start:p,x:l.x,y:l.y,layer:l}:null;render();return;}
    if(tool==="select"){selection={x:p[0],y:p[1],width:0,height:0};gesture={tool,start:p};drawOverlay();return;}
    if(tool==="text"){
      if(doc.layers.length>=100)return tell(t("每个图像项目最多 100 个图层"),true);
      const l={...base("text",t("文字"),Math.min(500,doc.width),100,p[0],p[1]),text:t("文字"),sourceWidth:Math.min(500,doc.width),sourceHeight:100,fontSize:48,font:"sans-serif",color:el("imageBrushColor").value};doc.layers.push(l);selected=l.id;setTool("move");commit();document.querySelector('[data-image-property="text"]').focus();return;
    }
    if(tool==="brush"){
      let l=layer();if(l?.type!=="paint"||l.angle!==0||l.x!==0||l.y!==0||l.flipX||l.flipY||l.width!==(l.sourceWidth||l.width)||l.height!==(l.sourceHeight||l.height)){if(doc.layers.length>=100)return; l={...base("paint",t("绘画图层"),doc.width,doc.height),sourceWidth:doc.width,sourceHeight:doc.height,strokes:[]};doc.layers.push(l);selected=l.id;}
      const stroke={color:el("imageBrushColor").value,size:Math.max(1,Math.min(1000,Number(el("imageBrushSize").value)||24)),points:[p]};l.strokes.push(stroke);gesture={tool,stroke};draw();return;
    }
    if(tool==="mask"){gesture={tool,last:p};maskLine(p,p);}
  });
  overlay.addEventListener("pointermove",event=>{
    if(!doc)return;const p=point(event);el("imagePointerPosition").textContent=`${Math.round(p[0])}, ${Math.round(p[1])}`;if(!gesture)return;
    if(gesture.tool==="hand"){viewport.scrollLeft=gesture.scrollX-(event.clientX-gesture.x);viewport.scrollTop=gesture.scrollY-(event.clientY-gesture.y);return;}
    if(gesture.tool==="move"){gesture.layer.x=Math.round(gesture.x+p[0]-gesture.start[0]);gesture.layer.y=Math.round(gesture.y+p[1]-gesture.start[1]);draw();return;}
    if(gesture.tool==="select"){selection={x:Math.round(Math.min(p[0],gesture.start[0])),y:Math.round(Math.min(p[1],gesture.start[1])),width:Math.round(Math.abs(p[0]-gesture.start[0])),height:Math.round(Math.abs(p[1]-gesture.start[1]))};drawOverlay();return;}
    if(gesture.tool==="brush"){if(gesture.stroke.points.length<12000)gesture.stroke.points.push(p);draw();return;}
    if(gesture.tool==="mask"){maskLine(gesture.last,p);gesture.last=p;}
  });
  function finishGesture(){if(!gesture)return;const edited=["move","brush"].includes(gesture.tool);gesture=null;if(edited)commit();else render();invalidateApproval();}
  ["pointerup","pointercancel","lostpointercapture"].forEach(event=>overlay.addEventListener(event,finishGesture));
  el("imageTools").onclick=event=>{const b=event.target.closest("[data-image-tool]");if(b)setTool(b.dataset.imageTool);};
  document.querySelectorAll("[data-image-property]").forEach(input=>{
    input.addEventListener("input",()=>{const l=layer();if(!l)return;const key=input.dataset.imageProperty;let value=["text","color"].includes(key)?input.value:Number(input.value);if(typeof value==="number"&&!Number.isFinite(value))return;if(key==="opacity")value=Math.max(0,Math.min(1,value/100));if(["width","height","fontSize"].includes(key))value=Math.max(1,Math.min(key==="fontSize"?1000:32768,value));l[key]=value;dirty=true;version++;invalidateApproval();draw();clearTimeout(timer);timer=setTimeout(()=>flush().catch(e=>tell(e.message,true)),800);});
    input.addEventListener("change",()=>commit());
  });
  function undo(delta){const next=historyIndex+delta;if(next<0||next>=history.length||!doc)return;historyIndex=next;doc=JSON.parse(history[next]);if(!doc.layers.some(l=>l.id===selected))selected=doc.layers.at(-1)?.id||null;resetMask();dirty=true;version++;invalidateApproval();render();clearTimeout(timer);timer=setTimeout(()=>flush().catch(e=>tell(e.message,true)),800);}
  el("imageUndo").onclick=()=>undo(-1);el("imageRedo").onclick=()=>undo(1);
  el("imageRotate").onclick=()=>{const l=layer();if(l){l.angle=(l.angle+90)%360;commit();}};
  el("imageFlip").onclick=()=>{const l=layer();if(l){l.flipX=!l.flipX;commit();}};
  el("imageDeleteLayer").onclick=()=>{if(!layer())return;doc.layers=doc.layers.filter(l=>l.id!==selected);selected=doc.layers.at(-1)?.id||null;commit();};
  el("imageDuplicateLayer").onclick=()=>{const l=layer();if(l&&doc.layers.length<100){const copy=clone(l);copy.id=crypto.randomUUID();copy.name=(copy.name+" "+t("副本")).slice(0,100);copy.x+=12;copy.y+=12;doc.layers.push(copy);selected=copy.id;commit();}};
  el("imageCrop").onclick=()=>{if(!selection||selection.width<32||selection.height<32)return;const rect=selection;doc.width=rect.width;doc.height=rect.height;doc.layers.forEach(l=>{l.x-=rect.x;l.y-=rect.y;});resetMask();commit();fit();};
  el("imageClearSelection").onclick=()=>{resetMask();invalidateApproval();render();};
  el("imageFit").onclick=fit;el("imageZoom").onchange=()=>{zoom=Math.max(.05,Math.min(4,Number(el("imageZoom").value)/100||.5));draw();};
  viewport.addEventListener("wheel",event=>{if(!event.ctrlKey&&!event.metaKey)return;event.preventDefault();zoom=Math.max(.05,Math.min(4,zoom*Math.exp(-event.deltaY*.003)));draw();},{passive:false});
  async function uploadBlob(blob,name,identity=pid,purpose="material"){const response=await fetch(`/api/projects/${identity}/image-editor/upload`,{method:"POST",headers:{"Content-Type":"application/octet-stream","X-File-Name":encodeURIComponent(name),"X-Image-Purpose":purpose},body:blob});const value=await response.json();if(!response.ok)throw Error(t(value.error||"导入失败"));if(purpose==="material")window.dispatchEvent(new CustomEvent("image-library-changed",{detail:{projectId:identity}}));return value;}
  async function addImage(file,identity=pid,full=false){
    const image=await imageFor(file.id,identity);if(pid!==identity) return;
    decoded.set(file.id,image);const scale=full?1:Math.min(1,doc.width/file.width,doc.height/file.height),w=Math.round(file.width*scale),h=Math.round(file.height*scale);
    if(doc.layers.length>=100)throw Error(t("每个图像项目最多 100 个图层"));
    const l={...base("image",file.name||t("图片"),w,h,(doc.width-w)/2,(doc.height-h)/2),file_id:file.id};doc.layers.push(l);selected=l.id;commit();
  }
  async function importFiles(files){
    if(!doc||loading)return;const identity=pid;loading=true;el("imageImport").disabled=true;
    try{for(const file of files){if(file.size>25*1024**2)throw Error(t("图片大小应在 25 MB 以内"));const value=await uploadBlob(file,file.name,identity);if(pid!==identity)break;if(!doc.layers.length){doc.width=value.width;doc.height=value.height;resetMask();}await addImage(value,identity); }fit();loading=false;await flush();}
    finally{loading=false;el("imageImport").disabled=false;el("imageFileInput").value="";}
  }
  el("imageImport").onclick=()=>el("imageFileInput").click();el("imageFileInput").onchange=run(()=>importFiles([...el("imageFileInput").files]));
  viewport.addEventListener("dragover",event=>{if([...event.dataTransfer.types].includes("Files")){event.preventDefault();event.dataTransfer.dropEffect="copy";}});
  viewport.addEventListener("drop",run(event=>{if(event.dataTransfer.files.length){event.preventDefault();return importFiles([...event.dataTransfer.files]);}}));
  const blob=(source,type="image/png",quality=.94)=>new Promise((resolve,reject)=>source.toBlob(value=>value&&value.type===type?resolve(value):reject(Error(t("当前环境不支持此图片格式，请使用 PNG"))),type,quality));
  el("imageMergeLayers").onclick=run(async()=>{
    if(!doc||!doc.layers.some(l=>l.visible))return;
    const identity=pid,stamp=version;draw();const image=await uploadBlob(await blob(canvas),t("合并图层"),identity);
    if(identity!==pid)return;if(stamp!==version)throw Error(t("画面已修改，请重新合并"));
    const bitmap=await imageFor(image.id,identity);decoded.set(image.id,bitmap);
    doc.layers=doc.layers.filter(l=>!l.visible);const merged={...base("image",t("合并图层"),doc.width,doc.height),file_id:image.id};doc.layers.push(merged);selected=merged.id;commit();await flush();
  });
  el("imageExport").onclick=run(async()=>{
    if(!doc)return;await flush();draw();const format=el("imageExportFormat").value,target=document.createElement("canvas");target.width=doc.width;target.height=doc.height;
    const context=target.getContext("2d");if(format==="jpeg"){context.fillStyle="#fff";context.fillRect(0,0,target.width,target.height);}context.drawImage(canvas,0,0);
    const data=await blob(target,"image/"+format), url=URL.createObjectURL(data),link=document.createElement("a");link.href=url;link.download=(el("imageDocumentName").textContent||"Omni Studio")+"."+(format==="jpeg"?"jpg":format);link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  });
  function openTask(){
    if(!doc)return;
    taskPrompt="";el("imageAIPrompt").textContent="";invalidateApproval();
    sourceOptions(window.StudioChat?.references()||[]);
    revealTask();loadModels();
  }
  function revealTask(open=true){
    el("imageChatTask").hidden=false;if(open)window.StudioChat?.open();
    requestAnimationFrame(()=>{if(layout.getPage()==="image")el("imageChatTask").scrollIntoView({block:"nearest"});});
  }
  function sourceOptions(refs=[],requested=null){
    const select=el("imageAISource"),options=[{value:"canvas",name:t("画布")}];
    for(const l of doc?.layers||[])options.push({value:"image_layer:"+l.id,name:t("图层")+" · "+l.name});
    for(const f of window.StudioImageLibrary?.files(pid)||[])options.push({value:"image_material:"+f.id,name:t("素材")+" · "+f.name});
    const targets=refs.filter(r=>["image_layer","image_material","image_canvas","project"].includes(r.kind)).map(r=>["project","image_canvas"].includes(r.kind)?"canvas":r.kind+":"+r.id);
    const chosen=requested??(targets.length===1?targets[0]:targets.length>1?"":"canvas");
    const empty=document.createElement("option");empty.value="";empty.textContent=t("选择处理对象");select.replaceChildren(empty);
    for(const item of options){const option=document.createElement("option");option.value=item.value;option.textContent=item.name;select.append(option);}
    select.value=options.some(o=>o.value===chosen)?chosen:"";
  }
  el("imageTaskClose").onclick=()=>{invalidateApproval();el("imageChatTask").hidden=true;};
  window.addEventListener("chat-references-changed",event=>{if(event.detail.projectId===pid&&!activeAI&&!aiBusy){sourceOptions(event.detail.references);invalidateApproval();}});
  async function loadModels(){
    try{const value=await request("/api/image-editor/models"),chosen=el("imageAIModel").value;models=value.models;const select=el("imageAIModel");select.replaceChildren();const empty=document.createElement("option");empty.value="";empty.textContent=t("选择图像模型");select.append(empty);for(const model of models){const option=document.createElement("option");option.value=model.provider_id+":"+model.model_alias;option.textContent=model.name;select.append(option);}if(models.some(m=>m.provider_id+":"+m.model_alias===chosen))select.value=chosen;el("imageAIConfiguration").hidden=models.length>0;}
    catch(error){el("imageAIStatus").textContent=error.message;}
    modelOperations();
  }
  function modelOperations(){
    const choice=models.find(m=>m.provider_id+":"+m.model_alias===el("imageAIModel").value);
    const allowed=choice?.operations||["edit","inpaint","generate","layers"];
    for(const option of el("imageAIOperation").options)option.disabled=!allowed.includes(option.value);
    if(!allowed.includes(el("imageAIOperation").value))el("imageAIOperation").value=allowed[0];
    el("imageAILayerCountField").hidden=el("imageAIOperation").value!=="layers";
    el("imageAISourceField").hidden=el("imageAIOperation").value==="generate";
  }
  el("imageAIConfigure").onclick=()=>{el("imageProviderForm").hidden=!el("imageProviderForm").hidden;if(!el("imageProviderForm").hidden)el("imageProviderURL").focus();};
  el("imageProviderForm").onsubmit=async event=>{
    event.preventDefault();const button=event.submitter;button.disabled=true;
    try{const choice=await request("/api/image-editor/providers",{name:el("imageProviderName").value.trim(),base_url:el("imageProviderURL").value.trim(),api_key:el("imageProviderKey").value.trim(),model_name:el("imageProviderModel").value.trim()});el("imageProviderKey").value="";el("imageProviderForm").hidden=true;await loadModels();el("imageAIModel").value=choice.provider_id+":"+choice.model_alias;modelOperations();invalidateApproval();window.dispatchEvent(new Event("model-providers-changed"));}
    catch(error){el("imageProviderStatus").textContent=error.message;}finally{button.disabled=false;}
  };window.addEventListener("model-providers-changed",()=>{invalidateApproval();loadModels();});
  for(const id of ["imageAIModel","imageAISource","imageAIOperation","imageAILayerCount","chatInput"])el(id).addEventListener("input",()=>{invalidateApproval();modelOperations();});
  el("imageAIModel").addEventListener("change",modelOperations);
  el("imageAISource").addEventListener("change",invalidateApproval);
  el("imageAIOperation").addEventListener("change",modelOperations);
  el("imageAIReject").onclick=invalidateApproval;
  function aiControls(){el("imageAIReview").disabled=aiBusy||!!activeAI||pendingRequests.has(pid);el("imageAIRecover").hidden=!pendingRequests.has(pid);el("imageAICancel").hidden=!activeAI;}
  function attachTask(identity,result){pendingRequests.delete(identity);if(pid===identity){activeAI={identity,job:result.job_id};invalidateApproval();el("imageAIStatus").textContent=t("图像任务处理中…");aiControls();pollAI();}}
  el("imageAIRecover").onclick=run(async()=>{const pending=pendingRequests.get(pid);if(!pending||aiBusy)return;const identity=pid;aiBusy=true;aiControls();try{attachTask(identity,await request(`/api/projects/${identity}/image-editor/ai`,pending));}finally{aiBusy=false;aiControls();}});
  el("imageAICancel").onclick=run(async()=>{const task=activeAI;if(!task)return;await request(`/api/projects/${task.identity}/image-editor/ai/${task.job}`,{cancel:true});if(activeAI===task){activeAI=null;clearTimeout(aiTimer);el("imageAIStatus").textContent=t("已停止本地等待，平台任务可能继续执行或计费");aiControls();}});
  el("imageAIReview").onclick=run(async()=>{
    if(!doc||aiBusy||activeAI||window.StudioAgentBridge.isLocked())return;
    const identity=pid,choice=models.find(m=>m.provider_id+":"+m.model_alias===el("imageAIModel").value),prompt=(el("chatInput").value.trim()||taskPrompt),operation=el("imageAIOperation").value;
    if(!choice)throw Error(t("请选择支持 Images API 的模型"));if(!prompt&&operation!=="layers")throw Error(t("请填写提示词"));if(operation==="inpaint"&&!maskUsed&&!(selection?.width>0&&selection?.height>0))throw Error(t("请先绘制蒙版或创建选区"));
    if(!choice.operations.includes(operation))throw Error(t("此模型不支持所选图像操作"));
    const layers=Number(el("imageAILayerCount").value);
    if(operation==="layers"&&(!Number.isInteger(layers)||layers<2||layers>8))throw Error(t("分层数量应为 2～8"));
    const source=el("imageAISource").value;
    if(operation!=="generate"&&!source)throw Error(t("选择处理对象"));
    if(operation==="inpaint"&&source.startsWith("image_material:"))throw Error(t("素材局部重绘前请先添加到画布"));
    await flush();if(pid!==identity)return;
    approval={identity,choice,prompt,operation,layers,source,version,request_id:crypto.randomUUID()};
    el("imageAIPrompt").textContent=prompt;
    const target=operation==="generate"?"":el("imageAISource").selectedOptions[0].textContent;
    el("imageAIApprovalSummary").textContent=[choice.name,t(({edit:"整图编辑",inpaint:"局部重绘",generate:"文生图",layers:"图像分层"})[operation]),target,t(operation==="layers"?"预计返回 {0} 个图层，按供应商规则计费。":"生成 1 张，按供应商规则计费。",[layers])].filter(Boolean).join("\n");el("imageAIApproval").hidden=false;
  });
  function maskPNG(){const output=document.createElement("canvas");output.width=doc.width;output.height=doc.height;const context=output.getContext("2d");context.fillStyle="#fff";context.fillRect(0,0,output.width,output.height);context.globalCompositeOperation="destination-out";if(maskUsed)context.drawImage(mask,0,0);if(selection)context.fillRect(selection.x,selection.y,selection.width,selection.height);return output;}
  el("imageAIConfirm").onclick=run(async()=>{
    if(aiBusy||activeAI||!approval||window.StudioAgentBridge.isLocked())return;
    const plan=approval;if(plan.identity!==pid||plan.version!==version){invalidateApproval();throw Error(t("画面已修改，请重新确认"));}
    aiBusy=true;el("imageAIConfirm").disabled=true;el("imageAIReview").disabled=true;aiResult=null;el("imageAIResult").hidden=true;
    try{
      draw();el("imageAIStatus").textContent=t("正在提交图像任务…");
      const sourceCopy=document.createElement("canvas");sourceCopy.width=doc.width;sourceCopy.height=doc.height;
      if(plan.source.startsWith("image_layer:")){
        const target=doc.layers.find(l=>l.id===plan.source.split(":")[1]);if(!target)throw Error(t("元素已删除，请重新选择"));
        paintLayer(sourceCopy.getContext("2d"),{...target,visible:true});
      }else sourceCopy.getContext("2d").drawImage(canvas,0,0);
      const maskCopy=plan.operation==="inpaint"?maskPNG():null;
      if(plan.operation!=="generate"&&plan.source.startsWith("image_material:")&&!window.StudioImageLibrary?.files(plan.identity).some(f=>f.id===plan.source.split(":")[1]))throw Error(t("素材已移除"));
      const source=plan.operation==="generate"?null:plan.source.startsWith("image_material:")?{id:plan.source.split(":")[1]}:await uploadBlob(await blob(sourceCopy),"canvas.png",plan.identity,"canvas");
      const maskFile=maskCopy?await uploadBlob(await blob(maskCopy),"mask.png",plan.identity,"mask"):null;
      aiClientRequest={request_id:plan.request_id,confirmed:true,prompt:plan.prompt,operation:plan.operation,layers:plan.layers,model:{provider_id:plan.choice.provider_id,model_alias:plan.choice.model_alias},image_id:source?.id,mask_id:maskFile?.id};
      pendingRequests.set(plan.identity,aiClientRequest);
      const result=await request(`/api/projects/${plan.identity}/image-editor/ai`,aiClientRequest);
      attachTask(plan.identity,result);
      if(pid===plan.identity&&el("chatInput").value.trim()===plan.prompt){el("chatInput").value="";el("chatInput").dispatchEvent(new Event("input",{bubbles:true}));}
    }catch(error){el("imageAIStatus").textContent=error.message;throw error;}
    finally{aiBusy=false;el("imageAIConfirm").disabled=false;aiControls();}
  });
  async function pollAI(){
    clearTimeout(aiTimer);const task=activeAI;if(!task)return;
    try{const result=await request(`/api/projects/${task.identity}/image-editor/ai/${task.job}`);if(activeAI!==task)return;
      if(result.status==="complete"){
        activeAI=null;window.dispatchEvent(new CustomEvent("image-library-changed",{detail:{projectId:task.identity}}));if(pid===task.identity){showAIResult(task.identity,result);aiControls();}return;
      }
      if(["failed","cancelled"].includes(result.status)){activeAI=null;if(pid===task.identity){el("imageAIStatus").textContent=t(result.error||"图像任务已取消");aiControls();}return;}
    }catch(error){if(pid===task.identity)el("imageAIStatus").textContent=t("连接中断，继续查询原任务");}
    aiTimer=setTimeout(pollAI,2500);
  }
  function showAIResult(identity,result){
    const files=result.images||[result.image];aiResult={identity,files};
    el("imageAIStatus").textContent=t(files.length>1?"已生成 {0} 个图层，原有图层未改动":"图像已生成，原有图层未改动",[files.length]);
    el("imageAIAddResult").textContent=t(files.length>1?"添加全部图层":"添加为新图层");
    el("imageAIResult").hidden=false;el("imageAIPreview").src=`/api/projects/${identity}/image-editor/files/${files[0].id}`;
    revealTask(false);
  }
  el("imageAIAddResult").onclick=run(async()=>{const result=aiResult;if(!result||result.identity!==pid)return;if(doc.layers.length+result.files.length>100)throw Error(t("每个图像项目最多 100 个图层"));for(const file of result.files){if(pid!==result.identity)return;await addImage({...file,name:file.name||t("AI 图像")},result.identity);}aiResult=null;el("imageAIResult").hidden=true;await flush();});
  async function load(identity,name){
    const token=++loadVersion;pid=identity;doc=null;decoded.clear();filteredLayers.clear();history=[];historyIndex=-1;dirty=false;selection=null;maskUsed=false;selected=null;invalidateApproval();taskPrompt="";el("imageAIPrompt").textContent="";el("imageChatTask").hidden=true;el("imageProviderForm").hidden=true;el("imageProviderKey").value="";
    canvas.width=0;overlay.width=0;el("imageDocumentName").textContent=name;el("imageLoadStatus").hidden=false;el("imageLoadStatus").textContent=t("读取中…");el("imageLayerList").replaceChildren();
    try{const value=await request(`/api/projects/${identity}/image-editor`);if(token!==loadVersion)return;doc=value.document;revision=value.revision;selected=doc.layers.at(-1)?.id||null;resetMask();await loadImages();if(token!==loadVersion)return;history=[JSON.stringify(doc)];historyIndex=0;render();requestAnimationFrame(fit);el("imageSaveStatus").textContent=t("已保存到本机");
      clearTimeout(aiTimer);activeAI=null;aiResult=null;el("imageAIResult").hidden=true;el("imageAIStatus").textContent="";
      const running=(value.tasks||[]).find(task=>["queued","running"].includes(task.status));
      sourceOptions();
      if(running){activeAI={identity,job:running.id};pendingRequests.delete(identity);el("imageAIStatus").textContent=t("图像任务处理中…");revealTask(false);pollAI();}
      else{const result=(value.tasks||[]).find(task=>task.status==="complete"&&!(task.images||[task.image]).every(file=>doc.layers.some(l=>l.file_id===file.id)));if(result)showAIResult(identity,result);}
      aiControls();
    }
    catch(error){if(token===loadVersion)tell(error.message,true);}
    finally{if(token===loadVersion)el("imageLoadStatus").hidden=true;}
    loadModels();
  }
  window.addEventListener("workspace-state",event=>{if(event.detail.projectType==="image"){el("imageDocumentName").textContent=event.detail.projectName;if(pid!==event.detail.projectId)load(event.detail.projectId,event.detail.projectName);}});
  window.addEventListener("workspace-layout",()=>{if(layout.getPage()==="image")requestAnimationFrame(fit);else{el("imageProviderKey").value="";el("imageProviderForm").hidden=true;}});
  window.addEventListener("resize",()=>{if(layout.getPage()==="image")fit();});
  window.addEventListener("language-change",()=>{setTool(tool);if(doc)render();loadModels();});
  window.addEventListener("beforeunload",event=>{if(dirty){event.preventDefault();event.returnValue="";}});
  document.addEventListener("keydown",event=>{
    if(layout.getPage()!=="image"||event.target.closest("input,textarea,select,[contenteditable=true]")||document.querySelector("dialog[open]"))return;
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="z"){event.preventDefault();undo(event.shiftKey?1:-1);return;}
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="s"){event.preventDefault();run(flush)();return;}
    if(event.metaKey||event.ctrlKey||event.altKey)return;
    const key=event.key.toLowerCase(),tools={v:"move",m:"select",b:"brush",q:"mask",t:"text",h:"hand"};
    if(tools[key]){event.preventDefault();setTool(tools[key]);}else if(["Delete","Backspace"].includes(event.key)){event.preventDefault();el("imageDeleteLayer").click();}else if(event.key==="Escape"){resetMask();invalidateApproval();render();}
  });
  window.StudioImageEditor={
    flush,
    openTask,
    async selectModel(provider,alias){
      await loadModels();
      if(!models.some(m=>m.provider_id===provider&&m.model_alias===alias))throw Error(t("选择图像模型"));
      el("imageAIModel").value=provider+":"+alias;modelOperations();invalidateApproval();
      taskPrompt="";el("imageAIPrompt").textContent="";sourceOptions(window.StudioChat?.references()||[]);revealTask();
    },
    async addMaterial(file,identity){
      if(identity!==pid||!doc||window.StudioAgentBridge.isLocked())throw Error(t("请在当前图像项目中添加素材"));
      await addImage(file,identity);await flush();
    },
    context(){return {projectId:pid,selected,revision,layers:doc?.layers.map(l=>({id:l.id,name:l.name,type:l.type}))||[]};},
    async prepare(identity){
      if(identity!==pid||!doc)throw Error(t("图像项目尚未加载"));
      finishGesture();await flush();return {image_revision:revision,selected_layer:selected};
    },
    lock(value){el("imageWorkspace").inert=value;el("imageChatTask").inert=value;},
    async sync(identity){
      if(identity!==pid||!doc)return;
      const value=await request(`/api/projects/${identity}/image-editor`);
      if(identity!==pid||value.revision===revision)return;
      if(dirty||saving||gesture)throw Error(t("本地有未保存的编辑，请保存后再同步 AI 操作"));
      const resized=doc.width!==value.document.width||doc.height!==value.document.height;
      doc=value.document;revision=value.revision;version++;invalidateApproval();
      if(!doc.layers.some(l=>l.id===selected))selected=doc.layers.at(-1)?.id||null;
      history=history.slice(0,historyIndex+1);history.push(JSON.stringify(doc));if(history.length>40)history.shift();historyIndex=history.length-1;
      if(resized)resetMask();await loadImages();if(identity!==pid)return;render();if(resized)fit();
      el("imageSaveStatus").textContent=t("已保存到本机");
    },
    review(identity,request,refs=[]){
      if(identity!==pid||activeAI||aiBusy)return;
      taskPrompt=request.prompt||"";el("imageAIPrompt").textContent=taskPrompt;el("imageAIOperation").value=request.operation;invalidateApproval();
      const chosen=models.find(m=>m.provider_id+":"+m.model_alias===el("imageAIModel").value);
      if(chosen&&!chosen.operations.includes(request.operation))el("imageAIModel").value="";
      sourceOptions(refs,request.source_kind?(request.source_kind==="canvas"?"canvas":request.source_kind+":"+request.source_id):null);
      modelOperations();revealTask();
    }
  };setTool("move");
})();
