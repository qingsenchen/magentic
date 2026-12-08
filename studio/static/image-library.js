"use strict";
/** Project-scoped image materials; internal masks and upload snapshots stay private. */
(() => {
  const el=id=>document.getElementById(id),t=(...args)=>window.StudioI18n.t(...args),mime="application/x-omni-image-material";
  let projectId=null,files=[],loaded=0,version=0,signature="",loading=false,pending=false;
  function render(){
    const query=el("imageMaterialSearch").value.trim().toLocaleLowerCase(),visible=files.filter(file=>file.name.toLocaleLowerCase().includes(query));
    el("imageMaterialCount").textContent=String(files.length);
    const next=JSON.stringify([projectId,visible,query,window.StudioI18n.locale]);if(next===signature)return;signature=next;
    const list=el("imageMaterialList");list.replaceChildren();
    if(!visible.length){const empty=document.createElement("p");empty.className="image-library-empty";empty.textContent=t(query?"没有匹配的素材":"暂无素材");list.append(empty);return;}
    for(const file of visible){
      const row=document.createElement("div");row.className="image-material";row.draggable=true;row.dataset.materialId=file.id;row.dataset.referenceKind="image_material";row.dataset.referenceId=file.id;
      const source=document.createElement("button");source.type="button";source.className="image-material-source";source.title=t("添加图层");
      const image=document.createElement("img");image.src=`/api/projects/${projectId}/image-editor/files/${file.id}`;image.alt="";image.loading="lazy";image.decoding="async";
      const text=document.createElement("span"),name=document.createElement("strong"),size=document.createElement("small");name.textContent=file.name;name.title=file.name;size.textContent=`${file.width} × ${file.height}`;text.append(name,size);source.append(image,text);
      const remove=document.createElement("button");remove.type="button";remove.className="image-material-remove";remove.title=t("从素材库移除");remove.setAttribute("aria-label",t("从素材库移除 {0}",[file.name]));remove.textContent="×";
      source.onclick=()=>perform(()=>window.StudioImageEditor.addMaterial(file,projectId));
      remove.onclick=()=>perform(async()=>{
        const identity=projectId,response=await fetch(`/api/projects/${identity}/image-editor/library/${file.id}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({remove:true})});
        if(!response.ok){const result=await response.json();throw Error(result.error||t("请求失败"));}
        if(identity===projectId){files=files.filter(item=>item.id!==file.id);render();}
      });
      row.ondragstart=event=>{if(window.StudioAgentBridge.isLocked()){event.preventDefault();return;}event.dataTransfer.setData(mime,JSON.stringify({projectId,id:file.id}));event.dataTransfer.effectAllowed="copy";};
      const ref=document.createElement("button");ref.type="button";ref.className="image-reference-handle";ref.dataset.referenceAction="";ref.draggable=false;ref.textContent="↗";ref.title=t("拖入对话或点击引用");ref.setAttribute("aria-label",t("引用到对话"));
      row.append(source,ref,remove);list.append(row);
    }
  }
  async function perform(action){try{await action();el("imageLibraryStatus").textContent="";}catch(error){el("imageLibraryStatus").textContent=t(error.message);toast(t(error.message),true);}}
  async function refresh(force=false){
    if(loading){if(force)pending=true;return;}
    if(!projectId||(!force&&Date.now()-loaded<5000))return;
    const identity=projectId,token=version;loading=true;
    try{const response=await fetch(`/api/projects/${identity}/image-editor/library`),value=await response.json();if(!response.ok)throw Error(value.error||t("请求失败"));if(identity!==projectId||token!==version)return;files=value.files;loaded=Date.now();el("imageLibraryStatus").textContent="";render();}
    catch(error){if(identity===projectId)el("imageLibraryStatus").textContent=t(error.message);}
    finally{loading=false;if(identity!==projectId||pending){pending=false;refresh(true);}}
  }
  const viewport=el("imageViewport");
  viewport.addEventListener("dragover",event=>{if([...event.dataTransfer.types].includes(mime)){event.preventDefault();event.dataTransfer.dropEffect="copy";viewport.classList.add("image-material-drop");}});
  viewport.addEventListener("dragleave",event=>{if(!viewport.contains(event.relatedTarget))viewport.classList.remove("image-material-drop");});
  document.addEventListener("dragend",()=>viewport.classList.remove("image-material-drop"));
  viewport.addEventListener("drop",event=>{
    if(![...event.dataTransfer.types].includes(mime))return;event.preventDefault();viewport.classList.remove("image-material-drop");
    perform(async()=>{const value=JSON.parse(event.dataTransfer.getData(mime));if(value.projectId!==projectId)throw Error(t("只能使用当前项目中的素材"));const file=files.find(file=>file.id===value.id);if(!file)throw Error(t("素材已移除"));await window.StudioImageEditor.addMaterial(file,projectId);});
  });
  el("imageMaterialSearch").oninput=render;
  window.addEventListener("workspace-state",event=>{
    if(event.detail.projectType!=="image")return;
    if(projectId!==event.detail.projectId){projectId=event.detail.projectId;version++;files=[];loaded=0;el("imageMaterialSearch").value="";render();}
    refresh();
  });
  window.addEventListener("image-library-changed",event=>{if(event.detail.projectId===projectId)refresh(true);});
  window.addEventListener("language-change",render);
  window.StudioImageLibrary={files:identity=>identity===projectId?files:[]};
})();
