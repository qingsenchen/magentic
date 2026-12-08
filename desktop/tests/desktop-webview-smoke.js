/** Opt-in debug-host check executed in the actual system WebView, never release. */
(async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function api(path, body, method = 'POST') {
    const response = await fetch(path, body ? {
      method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
    } : {});
    if (!response.ok) throw Error(`${path}: ${response.status}`);
    return response.json();
  }
  async function jobComplete(id) {
    // First launch on macOS may validate every bundled Mach-O dependency.
    for (let attempt = 0; attempt < 600; attempt++) {
      const {jobs} = await api('/api/state');
      const job = jobs.find(value => value.id === id);
      if (job?.status === 'complete') return job;
      if (job?.status === 'failed') throw Error(JSON.stringify(job));
      await sleep(200);
    }
    throw Error('Job timeout');
  }
  async function download(url, filename) {
    const completed = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        window.removeEventListener('magentic-smoke-download', finish);
        reject(Error(`Native download timeout: ${filename}`));
      }, 15000);
      function finish(event) {
        clearTimeout(timeout);
        window.removeEventListener('magentic-smoke-download', finish);
        event.detail ? resolve() : reject(Error(`Native download failed: ${filename}`));
      }
      window.addEventListener('magentic-smoke-download', finish);
    });
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    await completed;
    link.remove();
  }
  try {
    for (let attempt = 0; attempt < 200 && !document.querySelector('#projectSelect')?.options.length; attempt++) {
      await sleep(50);
    }
    if (!document.querySelector('#projectSelect')?.options.length) throw Error('Workspace did not load');
    if (window.StudioDesktopPreferences == null) throw Error('Preferences bootstrap missing');
    localStorage.setItem('magentic.locale', 'en');
    const {project} = await api('/api/state');
    const {job_ids: [id]} = await api(`/api/projects/${project.id}/generate`, {
      revision: project.revision, scene_ids: [project.scenes[0].id]
    });
    await jobComplete(id);
    const video = document.createElement('video');
    video.muted = true;
    video.src = `/media/${id}`;
    document.body.append(video);
    // The workspace mounts ArtPlayer on newly inserted video nodes. Wait for
    // its initial source assignment before starting playback in the WebView.
    for (let attempt = 0; attempt < 300 && video.readyState < 2 && !video.error; attempt++) {
      await sleep(50);
    }
    if (video.error) throw Error(`Media decoder: ${video.error.message}`);
    if (video.readyState < 2) throw Error('Native media load timeout');
    await Promise.race([
      new Promise((resolve, reject) => {
        video.addEventListener('timeupdate', () => { if (video.currentTime > .1) resolve(); });
        video.addEventListener('error', () => reject(Error(`Media decoder: ${video.error?.message}`)));
        video.play().catch(reject);
      }),
      new Promise((_, reject) => setTimeout(() => reject(Error('Native playback timeout')), 15000))
    ]);
    video.pause();
    await Promise.race([
      new Promise(resolve => {
        video.addEventListener('seeked', resolve, {once: true});
        video.currentTime = 2;
      }),
      sleep(5000).then(() => { throw Error('Native seek timeout'); })
    ]);
    if (Math.abs(video.currentTime - 2) > .1) throw Error('Incorrect seek position');

    const subtitle = URL.createObjectURL(new Blob(['1\n00:00:00,000 --> 00:00:01,000\n字幕测试\n'], {type: 'text/plain;charset=utf-8'}));
    await download(subtitle, 'magentic-smoke-subtitles.srt');
    URL.revokeObjectURL(subtitle);

    const {project: current} = await api('/api/state');
    current.timeline_order = [current.scenes[0].id];
    await api(`/api/projects/${current.id}`, current, 'PUT');
    const exported = await api(`/api/projects/${current.id}/export`, {});
    const exportJob = await jobComplete(exported.job_id || exported.job_ids[0]);
    await download(`/media/${exportJob.media_id}?download=1`, 'magentic-smoke-export.mp4');
    await download(`/api/projects/${current.id}/bundle`, 'magentic-smoke-project.zip');

    const {project: beforeImport} = await api('/api/state');
    const media = await fetch(`/media/${id}`).then(response => response.arrayBuffer());
    const imported = await fetch(`/api/projects/${current.id}/upload`, {
      method: 'POST', body: media,
      headers: {'Content-Type': 'application/octet-stream', 'X-Project-Revision': String(beforeImport.revision), 'X-File-Name': encodeURIComponent('macOS 导入.mp4')}
    });
    if (!imported.ok) throw Error(`Video import: ${imported.status}`);
    const afterImport = await imported.json();
    if (!afterImport.project.scenes.some(scene => scene.title === 'macOS 导入')) throw Error('Imported video missing');
    document.title = `MAGENTIC_SMOKE:PASS ${video.videoWidth}x${video.videoHeight} H.264 playback, seek, subtitle/video/ZIP downloads, import`;
  } catch (error) {
    document.title = 'MAGENTIC_SMOKE:FAIL ' + error.message;
  }
})();
