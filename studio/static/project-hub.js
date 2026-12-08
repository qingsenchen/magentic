"use strict";
(() => {
  const el=id=>document.getElementById(id), layout=window.StudioWorkspaceLayout, bridge=window.StudioAgentBridge;
  const t=(...args)=>window.StudioI18n.t(...args);
  let kind="video",busy=false;
  const run=fn=>async(...args)=>{try{await fn(...args);}catch(error){toast(error.message,true);}};
  function render(){
    const query=el("hubSearch").value.trim().toLocaleLowerCase(), list=el("hubProjectList");
    list.replaceChildren();
    const projects=bridge.projects().filter(p=>(p.name+" "+t(p.project_type==="image"?"图像项目":"视频项目")).toLocaleLowerCase().includes(query));
    for(const item of projects){
      const button=document.createElement("button");button.type="button";button.className="hub-project";button.dataset.projectId=item.id;
      const icon=document.createElementNS("http://www.w3.org/2000/svg","svg");icon.setAttribute("aria-hidden","true");
      const use=document.createElementNS(icon.namespaceURI,"use");use.setAttribute("href",item.project_type==="image"?"#i-image":"#i-film");icon.append(use);
      const text=document.createElement("span"), name=document.createElement("strong"),meta=document.createElement("small");
      name.textContent=item.name;meta.textContent=t(item.project_type==="image"?"图像项目":"视频项目")+" · "+new Date(item.updated*1000).toLocaleString(window.StudioI18n.locale,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});text.append(name,meta);
      button.append(icon,text);button.onclick=run(()=>bridge.openProject(item.id));list.append(button);
    }
    if(!projects.length){const p=document.createElement("p");p.textContent=t(query?"没有匹配的项目":"暂无项目");list.append(p);}
    el("hubCreateTitle").textContent=t(kind==="image"?"新建图像项目":"新建视频项目");
  }
  async function home(){await window.StudioImageEditor?.flush();await bridge.prepare();layout.showHome();render();}
  async function newProject(){await home();el("hubCreateForm").hidden=true;document.querySelector("[data-new-project-type]").focus();}
  document.querySelectorAll("[data-new-project-type]").forEach(button=>button.onclick=()=>{
    kind=button.dataset.newProjectType;el("hubCreateForm").hidden=false;el("hubImageSize").hidden=kind!=="image";
    el("hubProjectName").value=t(kind==="image"?"未命名图像":"未命名视频");el("hubCreateError").textContent="";render();el("hubProjectName").focus();el("hubProjectName").select();
  });
  el("hubCreateForm").onsubmit=async event=>{
    event.preventDefault();if(busy)return;busy=true;el("hubConfirmCreate").disabled=true;
    try{
      const values={name:el("hubProjectName").value.trim(),project_type:kind};
      if(kind==="image"){values.width=Number(el("hubWidth").value);values.height=Number(el("hubHeight").value);}
      await bridge.createProject(values);el("hubCreateForm").hidden=true;
    }catch(error){el("hubCreateError").textContent=error.message;}finally{busy=false;el("hubConfirmCreate").disabled=false;}
  };
  el("hubCancelCreate").onclick=()=>{el("hubCreateForm").hidden=true;};
  el("hubSearch").addEventListener("input",render);
  el("navHome").onclick=run(home);
  document.querySelector(".topbar>.brand").addEventListener("click",event=>{event.preventDefault();run(home)();});
  window.addEventListener("workspace-state",()=>{if(layout.getPage()==="home")render();});
  window.addEventListener("workspace-layout",()=>{if(layout.getPage()==="home")render();});
  window.addEventListener("language-change",render);
  window.StudioProjectHub={newProject:run(newProject),home:run(home)};
  render();
})();
