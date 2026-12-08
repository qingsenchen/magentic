"use strict";
/** Open projects share the editor shell; closing a tab never deletes its project. */
(() => {
  const nav=document.getElementById("projectTabs"),bridge=window.StudioAgentBridge,layout=window.StudioWorkspaceLayout;
  const key="omni-project-tabs",t=(...args)=>window.StudioI18n.t(...args);
  let opened=[],busy=false,signature="";
  try {const value=JSON.parse(localStorage.getItem(key)||"[]");if(Array.isArray(value))opened=[...new Set(value.filter(id=>typeof id==="string"&&/^[a-f0-9]{32}$/.test(id)))].slice(0,100);} catch {}
  function save(){try{localStorage.setItem(key,JSON.stringify(opened));}catch{}}
  function render(){
    const projects=bridge.projects(),current=bridge.referenceContext().projectId,page=layout.getPage();
    if(!projects.length)return;
    opened=opened.filter(id=>projects.some(p=>p.id===id));save();
    const active=["workspace","image"].includes(page)?current:null;
    const values=opened.map(id=>projects.find(p=>p.id===id));
    const next=JSON.stringify([values,active,busy,window.StudioI18n.locale]);if(next===signature)return;signature=next;
    const focused=nav.contains(document.activeElement)?document.activeElement?.dataset:null;
    nav.replaceChildren();
    for(const project of values){
      const row=document.createElement("div");row.className="project-tab";row.classList.toggle("active",project.id===active);
      const tab=document.createElement("button");tab.type="button";tab.role="tab";tab.dataset.projectTab=project.id;tab.id="project-tab-"+project.id;
      tab.setAttribute("aria-selected",String(project.id===active));tab.setAttribute("aria-controls",project.project_type==="image"?"imageWorkspace":"videoEditor");
      tab.tabIndex=project.id===(active||opened[0])?0:-1;tab.disabled=busy;tab.title=project.name;
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg"),use=document.createElementNS(svg.namespaceURI,"use");svg.setAttribute("aria-hidden","true");use.setAttribute("href",project.project_type==="image"?"#i-image":"#i-film");svg.append(use);
      const label=document.createElement("span");label.textContent=project.name;tab.append(svg,label);
      const close=document.createElement("button");close.type="button";close.className="project-tab-close";close.dataset.closeProjectTab=project.id;close.textContent="×";close.disabled=busy;close.setAttribute("aria-label",t("关闭项目标签 {0}",[project.name]));close.title=t("关闭标签");
      row.append(tab,close);nav.append(row);
    }
    if(focused){const id=focused.projectTab||focused.closeProjectTab;nav.querySelector(`[data-${focused.projectTab?"project-tab":"close-project-tab"}="${id}"]`)?.focus({preventScroll:true});}
    nav.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  async function action(fn){if(busy)return;busy=true;render();try{await fn();}catch(error){toast(error.message,true);}finally{busy=false;render();}}
  nav.onclick=event=>{
    const close=event.target.closest("[data-close-project-tab]"),tab=event.target.closest("[data-project-tab]");
    if(close)return action(async()=>{
      const id=close.dataset.closeProjectTab,index=opened.indexOf(id),remaining=opened.filter(value=>value!==id);
      if(bridge.referenceContext().projectId===id&&["workspace","image"].includes(layout.getPage())){
        if(remaining.length)await bridge.openProject(remaining[Math.min(index,remaining.length-1)]);
        else {await bridge.prepare();layout.showHome();}
      }
      opened=remaining;save();
    });
    if(tab)action(()=>bridge.openProject(tab.dataset.projectTab));
  };
  nav.addEventListener("wheel",event=>{if(nav.scrollWidth>nav.clientWidth&&Math.abs(event.deltaY)>Math.abs(event.deltaX)){event.preventDefault();nav.scrollLeft+=event.deltaY;}},{passive:false});
  nav.onkeydown=event=>{
    if(!event.target.matches('[role="tab"]')||!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
    event.preventDefault();const tabs=[...nav.querySelectorAll('[role="tab"]')],index=tabs.indexOf(event.target);
    const next=event.key==="Home"?0:event.key==="End"?tabs.length-1:(index+(event.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;
    tabs.forEach((tab,i)=>tab.tabIndex=i===next?0:-1);tabs[next].focus();
  };
  window.addEventListener("project-opened",event=>{const id=event.detail.projectId;if(!opened.includes(id))opened.push(id);save();render();});
  for(const event of ["workspace-state","workspace-layout","language-change"])window.addEventListener(event,render);
  render();
})();
