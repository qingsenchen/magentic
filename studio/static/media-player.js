"use strict";

/** ArtPlayer controls the original video node, shared with the editing tools. */
(() => {
  const players = new Map();
  const posters = new WeakMap();
  const disposers = new WeakMap();
  const t = (...args) => window.StudioI18n.t(...args);
  const svg = name => '<svg aria-hidden="true"><use href="#i-'+name+'"></use></svg>';
  const timecode = seconds => {
    let frames = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 24));
    const last = frames % 24; frames = Math.floor(frames / 24);
    return [Math.floor(frames / 3600), Math.floor(frames / 60) % 60, frames % 60, last].map(value => String(value).padStart(2,'0')).join(':');
  };
  Artplayer.LOG_VERSION = false;
  Artplayer.CONTEXTMENU = false;
  Artplayer.FULLSCREEN_WEB_IN_BODY = false;

  function stepFrame(video, direction) {
    video.pause();
    let start = 0, end = video.duration;
    if (video.id === 'player') {
      const context = window.StudioAgentBridge?.referenceContext();
      const scene = context?.project?.scenes.find(item => item.id === context.selected);
      if (scene) { start = scene.trim_start || 0; end = scene.trim_end; }
    }
    if (!Number.isFinite(end)) return;
    video.currentTime = Math.max(start, Math.min(end - 1/24, (Math.round(video.currentTime * 24) + direction) / 24));
  }

  function transport(art, video) {
    art.controls.remove('time');
    const display = document.createElement('div');
    display.className = 'media-timecode';
    display.innerHTML = '<span data-media-time="current"></span><span class="media-time-separator">/</span><span class="media-duration" data-media-time="duration"></span>';
    art.template.$controlsLeft.append(display);
    const center = art.template.$controlsCenter;
    const button = (direction, icon) => {
      const node = document.createElement('button');
      node.type = 'button'; node.className = 'media-frame-step'; node.dataset.frameStep = direction;
      node.innerHTML = svg(icon);
      node.onclick = () => stepFrame(video, direction);
      return node;
    };
    center.append(button(-1,'frame-back'), art.template.$player.querySelector('.art-control-playAndPause'), button(1,'frame-next'));
    art.template.$controlsRight.prepend(art.template.$player.querySelector('.art-control-volume'));
  }

  function monitorLoading(art, video) {
    let timer = null, allowed = false;
    const waiting = () => !!video.getAttribute('src') && !video.hidden && !video.error && (video.seeking || video.readyState < 2);
    const update = () => {
      clearTimeout(timer); allowed = false; art.loading.show = false;
      if (video.readyState >= 2 && !video.seeking) art.template.$poster.style.display = 'none';
      if (waiting()) timer = setTimeout(() => { if (waiting()) { allowed = true; art.loading.show = true; } }, 180);
    };
    // ArtPlayer also toggles loading for paused seeks and for an initially empty URL.
    art.on('loading', visible => { if (visible && (!allowed || !waiting())) art.loading.show = false; });
    const events = ['loadstart','loadeddata','canplay','seeking','seeked','waiting','playing','error','emptied'];
    for (const event of events) video.addEventListener(event, update);
    update();
    disposers.set(art, () => { clearTimeout(timer); for (const event of events) video.removeEventListener(event, update); });
  }

  function sync(video) {
    const art = players.get(video);
    if (!art) return;
    art.template.$container.hidden = video.hidden || !video.getAttribute('src');
    // The editor sets sources directly; never replace the node or reload it here.
    art.option.url = video.getAttribute('src') || '';
    const poster = video.getAttribute('poster') || '';
    if (posters.get(video) !== poster) { posters.set(video, poster); art.poster = poster; }
  }

  function labelControls(art) {
    const controls = [
      ['.art-control-playAndPause', art.playing ? '暂停' : '播放'],
      ['.art-control-volume', art.muted ? '取消静音' : '静音'],
      ['.art-control-fullscreen', art.fullscreen ? '退出全屏' : '全屏'],
      ['.art-control-fullscreenWeb', art.fullscreenWeb ? '退出全屏' : '全屏'],
      ['.art-control-playbackRate', '播放速度'], ['.art-control-setting', '播放设置'],
    ];
    for (const [selector, label] of controls) {
      const node = art.template.$player.querySelector(selector);
      if (!node) continue;
      node.setAttribute('aria-label', t(label));
      node.setAttribute('role', 'button');
      node.tabIndex = 0;
    }
    const progress = art.template.$progress;
    progress.tabIndex = 0;
    progress.setAttribute('role', 'slider');
    progress.setAttribute('aria-label', t('定位'));
    progress.setAttribute('aria-valuemin', '0');
    progress.setAttribute('aria-valuemax', String(art.duration || 0));
    progress.setAttribute('aria-valuenow', String(art.currentTime || 0));
    for (const [key, label, value] of [['current','当前时间',art.currentTime],['duration','总时长',art.duration]]) {
      const node = art.template.$controls.querySelector('[data-media-time="'+key+'"]');
      node.textContent = timecode(value); node.setAttribute('aria-label',t(label));
    }
    art.template.$controls.querySelectorAll('[data-frame-step]').forEach(button => {
      const label = t(Number(button.dataset.frameStep) < 0 ? '上一帧' : '下一帧');
      button.title = label; button.setAttribute('aria-label', label);
    });
    art.template.$controls.querySelectorAll('.art-selector-item').forEach(item => {
      item.tabIndex = 0;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(Number(item.dataset.value) === art.playbackRate));
    });
  }

  function mount(video) {
    if (players.has(video) || !video.isConnected) return;
    const container = document.createElement('div');
    container.className = 'studio-player';
    container.hidden = video.hidden || !video.getAttribute('src');
    const classes = [...video.classList], muted = video.muted, volume = video.volume;
    video.before(container);
    video.controls = false;
    const art = new Artplayer({
      container, url:video.getAttribute('src') || '', poster:video.getAttribute('poster') || '',
      proxy:() => video, lang:window.StudioI18n.locale === 'en' ? 'en' : 'zh-cn',
      theme:'#8eb9ec', volume, muted, mutex:false, autoplay:false, autoPlayback:false,
      icons:{play:svg('play'),pause:svg('pause'),volume:svg('volume'),volumeClose:svg('muted'),fullscreenOn:svg('fullscreen'),fullscreenOff:svg('fullscreen-exit'),fullscreenWebOn:svg('fullscreen'),fullscreenWebOff:svg('fullscreen-exit')},
      playbackRate:false, setting:false, hotkey:false, gesture:false, fullscreen:true,
      fullscreenWeb:!document.fullscreenEnabled && !document.webkitFullscreenEnabled,
      playsInline:true, moreVideoAttr:{controls:false, preload:video.preload || 'metadata'},
      i18n:{'zh-cn':{'Play Speed':'播放速度','Normal':'正常','Fullscreen':'全屏','Exit Fullscreen':'退出全屏'}},
      controls:[{
        name:'playbackRate', position:'right', index:25, html:'1×',
        selector:[0.5, 0.75, 1, 1.25, 1.5, 2].map(value => ({html:String(value)+'×', value, default:value === 1})),
        onSelect(item) { this.playbackRate = Number(item.value); return item.html; },
      }],
    });
    video.classList.add(...classes);
    players.set(video, art);
    transport(art, video);
    monitorLoading(art, video);
    const root = art.template.$player;
    root.tabIndex = 0;
    root.setAttribute('aria-label', t('视频预览'));
    // Project subtitles stay visible inside the player's fullscreen element.
    if (video.id === 'player') root.append(document.getElementById('subtitleOverlay'));
    root.addEventListener('keydown', event => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input,textarea,select,button,[contenteditable=true]')) return;
      const button = event.target.closest('[role=button],[role=menuitemradio]');
      if (button && ['Enter',' '].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        if (button.matches('.art-control-playAndPause')) art.toggle();
        else if (button.matches('.art-control-volume')) art.muted = !art.muted;
        else if (button.matches('.art-control-playbackRate')) button.querySelector('.art-selector-item')?.focus();
        else button.click();
        return;
      }
      if (button) return;
      const keys = [' ', 'k', 'm', 'f', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === ' ' || event.key === 'k') { if (!event.repeat) art.toggle(); }
      else if (event.key === 'm') art.muted = !art.muted;
      else if (event.key === 'f') { if (art.fullscreenEnabled) art.fullscreen = !art.fullscreen; else art.fullscreenWeb = !art.fullscreenWeb; }
      else if (Number.isFinite(video.duration)) {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (!event.shiftKey) stepFrame(video, event.key === 'ArrowRight' ? 1 : -1);
          else video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + (event.key === 'ArrowRight' ? 1 : -1)));
        } else video.currentTime = event.key === 'Home' ? 0 : video.duration;
      }
    });
    for (const event of ['play','pause','volumechange','durationchange','timeupdate','ratechange']) video.addEventListener(event, () => labelControls(art));
    art.on('fullscreen', () => labelControls(art));
    art.on('fullscreenWeb', () => labelControls(art));
    labelControls(art);
    sync(video);
  }

  function scan(root) {
    if (root.nodeType !== Node.ELEMENT_NODE && root !== document) return;
    if (root.matches?.('video')) mount(root);
    root.querySelectorAll('video').forEach(mount);
  }
  scan(document);
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes' && record.target.matches('video')) sync(record.target);
      for (const node of record.addedNodes) scan(node);
    }
    for (const [video, art] of players) {
      if (video.isConnected) continue;
      players.delete(video);
      disposers.get(art)?.();
      video.pause();
      art.destroy();
    }
  }).observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['hidden','src','poster']});

  window.addEventListener('language-change', () => {
    for (const art of players.values()) {
      const old = Object.keys(art.i18n.languages['zh-cn']).map(key => [key, art.i18n.get(key)]);
      art.option.lang = window.StudioI18n.locale === 'en' ? 'en' : 'zh-cn';
      art.i18n.init();
      const changes = new Map(old.map(([key, value]) => [value, art.i18n.get(key)]));
      // Translate player-authored controls only; project subtitle text is untouched.
      for (const root of [art.template.$controls, art.template.$setting]) {
        if (!root) continue;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode, value = node.nodeValue.trim();
          if (changes.has(value)) node.nodeValue = node.nodeValue.replace(value, changes.get(value));
        }
        root.querySelectorAll('[data-tooltip],[title]').forEach(node => {
          for (const attr of ['data-tooltip','title']) if (changes.has(node.getAttribute(attr))) node.setAttribute(attr, changes.get(node.getAttribute(attr)));
        });
      }
      art.template.$player.setAttribute('aria-label', t('视频预览'));
      labelControls(art);
    }
  });
  window.StudioMediaPlayers = {get:video => players.get(typeof video === 'string' ? document.getElementById(video) : video)};
})();
