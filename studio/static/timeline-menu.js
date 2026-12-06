"use strict";

/** Project-scoped clip commands; text inputs retain their native shortcuts. */
(() => {
  const canvas=document.getElementById('timelineCanvas');
  const menu=document.createElement('div');menu.id='timelineContextMenu';menu.className='timeline-context-menu';menu.setAttribute('role','menu');menu.hidden=true;document.body.append(menu);
  const t=(...args)=>window.StudioI18n.t(...args);
  const context=()=>window.StudioAgentBridge.referenceContext();
  const timeline=()=>window.StudioTimeline;
  const modifier=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl+';
  let projectId=null,clipboard={available:false},target=null,returnFocus=null,opening=0;
  function locate(node) {
    const element=node.closest('#timeline [data-scene],#sourceTrack [data-scene],[data-sound],[data-audio],[data-subtitle]');
    if(!element||!canvas.contains(element))return null;
    const d=element.dataset;
    return {kind:d.sound?'sound':d.audio?'dialogue':d.subtitle?'subtitle':element.closest('#sourceTrack')?'source':'video',id:d.sound||d.audio||d.subtitle||d.scene};
  }
  function clip(pick) {
    const p=context().project;if(!p||!pick)return null;
    const list=pick.kind==='video'||pick.kind==='source'?p.scenes:pick.kind==='dialogue'?p.audio_clips:pick.kind==='sound'?p.finishing.sounds:p.finishing.subtitles;
    const value=list.find(c=>c.id===pick.id);
    return value&&(!['video','source'].includes(pick.kind)||p.timeline_order.includes(pick.id))?value:null;
  }
  function elementFor(pick) {
    if(!pick)return canvas;
    const nodes=canvas.querySelectorAll('[data-scene],[data-sound],[data-audio],[data-subtitle]');
    return [...nodes].find(node=>{const found=locate(node);return found?.kind===pick.kind&&found.id===pick.id;})||canvas;
  }
  function close(restore=false) {
    menu.hidden=true;opening++;
    canvas.querySelectorAll('.timeline-context-selected').forEach(node=>node.classList.remove('timeline-context-selected'));
    if(restore){const node=returnFocus?.isConnected?returnFocus:elementFor(target);if(node===canvas)node.tabIndex=-1;node.focus({preventScroll:true});}
  }
  async function loadClipboard() {
    const id=context().projectId;if(!id)return;
    const response=await fetch(`/api/projects/${id}/edit/clipboard`);
    if(!response.ok)return;
    const value=await response.json();if(id===context().projectId)clipboard=value;
  }
  function beforeAt(time) {
    let start=0;
    const p=context().project;
    for(const id of p.timeline_order){const c=p.scenes.find(item=>item.id===id),length=c.trim_end-c.trim_start;if(time<start+length/2)return id;start+=length;}
    return null;
  }
  async function execute(action,pick=target,time=timeline().position) {
    if(window.StudioAgentBridge.isLocked()||timeline().isBusy)return;
    const id=context().projectId,c=clip(pick);
    if(action!=='paste'&&!c)return;
    const before=pick?.kind==='video'?pick.id:beforeAt(time);
    close(false);
    const result=await timeline().command({operation:action,kind:pick?.kind,clip_id:pick?.id,before_scene_id:before,time});
    if(id!==context().projectId)return;
    if(result?.clipboard)clipboard=result.clipboard;
    if(result){
      if(result.clip_id)target={kind:result.kind||pick?.kind,id:result.clip_id};
      else if(['cut','delete'].includes(action))target=null;
      const node=target?elementFor(target):canvas;if(node===canvas)node.tabIndex=-1;node.focus({preventScroll:true});
    }
  }
  function items(pick) {
    const c=clip(pick),locked=window.StudioAgentBridge.isLocked()||timeline().isBusy;
    if(pick?.kind==='source')return [{action:'detach',label:'分离原声',icon:'wave',disabled:locked||!c?.media_id}];
    const rows=[{action:'copy',label:'拷贝',icon:'copy',key:modifier+'C',disabled:locked||!c},{action:'cut',label:'剪切',icon:'cut',key:modifier+'X',disabled:locked||!c},{action:'paste',label:'粘贴',icon:'copy',key:modifier+'V',disabled:locked||!clipboard.available}];
    if(c){
      let start=c.start||0,end=c.end??(start+c.trim_end-c.trim_start);
      if(pick.kind==='video'){const p=context().project;start=p.timeline_order.slice(0,p.timeline_order.indexOf(c.id)).reduce((sum,id)=>{const v=p.scenes.find(item=>item.id===id);return sum+v.trim_end-v.trim_start;},0);end=start+c.trim_end-c.trim_start;}
      rows.push(null,{action:'split',label:'分割片段',icon:'cut',key:modifier+'B',disabled:locked||pick.kind==='subtitle'||!c.media_id&&!c.asset_id||timeline().position-start<1/24-.000001||end-timeline().position<1/24-.000001});
      if(pick.kind==='video')rows.push({action:'detach',label:'分离原声',icon:'wave',disabled:locked||!c.media_id});
      rows.push(null,{action:'delete',label:'删除',icon:'trash',key:'⌫ / Del',disabled:locked,danger:true});
    }
    return rows;
  }
  function render(pick,time) {
    menu.replaceChildren();
    for(const item of items(pick)){
      if(!item){const line=document.createElement('div');line.className='timeline-menu-separator';line.setAttribute('role','separator');menu.append(line);continue;}
      const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');button.dataset.clipAction=item.action;button.disabled=!!item.disabled;
      if(item.danger)button.className='destructive';
      button.innerHTML='<svg aria-hidden="true"><use href="#i-'+item.icon+'"></use></svg>';
      const text=document.createElement('span');text.textContent=t(item.label);button.append(text);
      if(item.key){const key=document.createElement('kbd');key.textContent=item.key;button.append(key);}
      button.onclick=()=>execute(item.action,pick,item.action==='split'?timeline().position:time);
      menu.append(button);
    }
  }
  canvas.addEventListener('contextmenu',async event=>{
    if(event.target.closest('input,textarea,select')||!context().project)return;
    event.preventDefault();close(false);
    target=locate(event.target);returnFocus=target?elementFor(target):canvas;
    if(target)returnFocus.classList.add('timeline-context-selected');
    const time=Math.max(0,(event.clientX-canvas.getBoundingClientRect().left-70)/timeline().pixelsPerSecond);
    render(target,time);menu.hidden=false;
    menu.style.left=String(Math.max(8,Math.min(event.clientX,innerWidth-menu.offsetWidth-8)))+'px';
    menu.style.top=String(Math.max(8,Math.min(event.clientY,innerHeight-menu.offsetHeight-8)))+'px';
    menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
    const version=++opening;
    await loadClipboard().catch(()=>{});
    if(version===opening&&!menu.hidden){
      const paste=menu.querySelector('[data-clip-action="paste"]');
      if(paste)paste.disabled=window.StudioAgentBridge.isLocked()||timeline().isBusy||!clipboard.available;
      if(!menu.contains(document.activeElement))menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
    }
  });
  document.addEventListener('pointerdown',event=>{if(!menu.hidden&&!menu.contains(event.target))close(false);},true);
  document.addEventListener('keydown',event=>{
    if(!menu.hidden){
      const shortcut=(event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey?({c:'copy',x:'cut',v:'paste',b:'split'})[event.key.toLowerCase()]:event.key==='Delete'||event.key==='Backspace'?'delete':null;
      if(shortcut){event.preventDefault();event.stopImmediatePropagation();const button=menu.querySelector(`[data-clip-action="${shortcut}"]`);if(button&&!button.disabled)button.click();return;}
      const buttons=[...menu.querySelectorAll('button:not(:disabled)')],index=buttons.indexOf(document.activeElement);
      if(['Escape','Tab','ArrowDown','ArrowUp','Home','End'].includes(event.key)){
        event.preventDefault();event.stopImmediatePropagation();
        if(event.key==='Escape'||event.key==='Tab'){close(true);return;}
        const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();return;
      }
      if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopImmediatePropagation();document.activeElement?.click();return;}
    }
    if(event.defaultPrevented||event.isComposing||document.querySelector('dialog[open]')||event.target.closest('input,textarea,select,[contenteditable=true]')||!canvas.contains(event.target))return;
    const pick=locate(event.target)||([canvas,document.getElementById('playheadHandle')].includes(event.target)?{kind:'video',id:context().selected}:null);
    if(!pick)return;
    const key=event.key.toLowerCase(),modifierKey=(event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey;
    const action=modifierKey?({c:'copy',x:'cut',v:'paste',b:'split'})[key]:event.key==='Delete'||event.key==='Backspace'?'delete':null;
    if(!action||pick.kind==='source')return;
    if(action==='split'&&pick.kind==='subtitle'){event.preventDefault();event.stopImmediatePropagation();return;}
    event.preventDefault();event.stopImmediatePropagation();execute(action,pick);
  },true);
  window.addEventListener('workspace-state',()=>{const id=context().projectId;if(id!==projectId){projectId=id;clipboard={available:false};close(false);loadClipboard().catch(()=>{});}else if(target&&!clip(target))close(false);});
  window.addEventListener('language-change',()=>close(true));
  window.addEventListener('resize',()=>close(false));window.addEventListener('blur',()=>close(false));
  for(const eventName of ['wheel','touchmove'])document.addEventListener(eventName,event=>{if(!menu.hidden&&!menu.contains(event.target))close(false);},{capture:true,passive:true});
  if(context().projectId){projectId=context().projectId;loadClipboard().catch(()=>{});}
})();
