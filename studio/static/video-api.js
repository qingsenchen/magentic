'use strict';
(() => {
  const el = id => document.getElementById(id);
  let current, busy = false, configureOnly = false;
  async function open(options={}) {
    configureOnly=!!options.configureOnly;
    try {
      current = await api('/api/video-api');
      el('videoApiKey').value = '';
      el('videoApiClear').checked = false;
      el('videoApiKeyState').textContent = window.StudioI18n.t(current.has_api_key ? "已保存 · 留空保留" : "未配置");
      el('videoApiRatio').value = current.aspect_ratio;
      el('videoApiDuration').value = String(current.duration_seconds);
      el('videoApiEnabled').checked = current.enabled;
      el('videoApiEnabled').closest('label').hidden=configureOnly;
      el('videoApiMessage').textContent = '';
      el('videoApiDialog').showModal();
    } catch (error) { toast(error.message, true); }
  }
  el('openVideoAPI').onclick=()=>open({configureOnly:true});
  el('headerVideoAPISettings').onclick=()=>open({configureOnly:true});
  window.StudioVideoAPI={open};
  el('videoApiForm').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    const button = el('videoApiForm').querySelector('[type="submit"]');
    button.disabled = true;
    try {
      if (!configureOnly) {
        if (window.StudioAgentBridge.isLocked()) throw Error(window.StudioI18n.t("请等待 AI 完成后切换模型"));
        await window.StudioAgentBridge.prepare();
      }
      current = await api('/api/video-api', {
        configure_only:configureOnly, enabled: el('videoApiEnabled').checked, duration_seconds: Number(el('videoApiDuration').value),
        aspect_ratio: el('videoApiRatio').value, api_key: el('videoApiKey').value.trim(),
        clear_api_key: el('videoApiClear').checked, updated: current.updated,
      }, 'PUT');
      el('videoApiKey').value = '';
      el('videoApiDialog').close();
      window.dispatchEvent(new Event('local-models-changed'));
      const projectId=window.StudioAgentBridge.referenceContext().projectId;
      if(projectId)await window.StudioAgentBridge.sync(projectId);
      toast(window.StudioI18n.t("视频 API 配置已保存"));
    } catch (error) {
      el('videoApiMessage').textContent = error.message;
    } finally { busy = false; button.disabled = false; }
  };
  el('videoApiDialog').addEventListener('close', () => { el('videoApiKey').value = ''; });
})();
