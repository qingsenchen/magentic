/** Opt-in debug-host check executed in the actual system WebView, never release. */
(async () => {
  async function api(path, body) {
    const response = await fetch(path, body ? {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
    } : {});
    if (!response.ok) throw Error(`${path}: ${response.status}`);
    return response.json();
  }
  try {
    if (!document.querySelector('#projectSelect')?.options.length) throw Error('Workspace did not load');
    if (window.StudioDesktopPreferences == null) throw Error('Preferences bootstrap missing');
    localStorage.setItem('shapemove.locale', 'en');
    const {project} = await api('/api/state');
    const {job_ids: [id]} = await api(`/api/projects/${project.id}/generate`, {
      revision: project.revision, scene_ids: [project.scenes[0].id]
    });
    for (let attempt = 0; attempt < 100; attempt++) {
      const {jobs} = await api('/api/state');
      const job = jobs.find(value => value.id === id);
      if (job.status === 'complete') break;
      if (job.status === 'failed') throw Error(JSON.stringify(job));
      if (attempt === 99) throw Error('Generation timeout');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const video = document.createElement('video');
    video.muted = true;
    video.src = `/media/${id}`;
    document.body.append(video);
    await Promise.race([
      new Promise((resolve, reject) => {
        video.addEventListener('timeupdate', () => { if (video.currentTime > .1) resolve(); });
        video.addEventListener('error', () => reject(Error(`Media decoder: ${video.error?.message}`)));
        video.play().catch(reject);
      }),
      new Promise((_, reject) => setTimeout(() => reject(Error('Native playback timeout')), 15000))
    ]);
    document.title = `SHAPEMOVE_SMOKE:PASS ${video.videoWidth}x${video.videoHeight} H.264 playback`;
  } catch (error) {
    document.title = 'SHAPEMOVE_SMOKE:FAIL ' + error.message;
  }
})();
