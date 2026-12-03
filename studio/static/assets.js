"use strict";

/** Library UI owns browsing/forms; edits go through the shared versioned service. */
(() => {
  const el = (id) => document.getElementById(id);
  const bridge = window.StudioAgentBridge;
  const esc = escapeHTML;
  const kinds = {
    get character() { return window.StudioI18n.t("角色"); },
    get look() { return window.StudioI18n.t("造型"); },
    get location() { return window.StudioI18n.t("场景"); },
    get prop() { return window.StudioI18n.t("道具"); },
    get style() { return window.StudioI18n.t("风格"); },
    get image() { return window.StudioI18n.t("图片"); },
    get video() { return window.StudioI18n.t("视频"); },
    get audio() { return window.StudioI18n.t("音频"); },
    get voice() { return window.StudioI18n.t("音色"); },
  };
  const creativeKinds = ["character", "look", "location", "prop", "style"];
  let items = [],
    selectedAsset = null,
    libraryOpen = false,
    signature = "",
    projectId = null;
  let busy = false;
  const context = () => bridge.referenceContext();
  const base = () => `/api/projects/${context().projectId}`;
  const currentShot = () =>
    context().project?.scenes.find((s) => s.id === context().selected);
  const err = (error, id = "assetError") => {
    el(id).textContent = error.message;
  };
  const run =
    (fn, id) =>
    async (...args) => {
      if (busy) return;
      busy = true;
      el(id || "assetError").textContent = "";
      try {
        await fn(...args);
      } catch (error) {
        err(error, id);
      } finally {
        busy = false;
      }
    };
  const thumb = (asset, version = asset.versions[0]) => {
    if (version.file?.media_type === "image")
      return `<img src="${esc(version.file.url)}" alt="${esc(asset.name)}" loading="lazy">`;
    if (asset.kind === "video" && version.metadata.source_id)
      return `<img src="/media/${esc(version.metadata.source_id)}/thumb" alt="${esc(asset.name)}" loading="lazy">`;
    if (asset.kind === "character") {
      const reference = listVersions("image").find(v => (version.metadata.reference_version_ids || []).includes(v.id) && v.file);
      if (reference) return `<img src="${esc(reference.file.url)}" alt="${esc(asset.name)}" loading="lazy">`;
    }
    return `<span class="asset-type-art">${esc(kinds[asset.kind])}</span>`;
  };
  const date = (value) => new Date(value * 1000).toLocaleString(window.StudioI18n.locale);
  const listVersions = (kind, list = items) =>
    list
      .filter((a) => a.kind === kind)
      .flatMap((a) => a.versions.map((v) => ({ ...v, asset: a })));
  const versionName = (id) => {
    for (const a of items) {
      const v = a.versions.find((v) => v.id === id);
      if (v) return `${v.name} · v${v.number}`;
    }
    return window.StudioI18n.t("已固定的历史版本");
  };
  const checkLock = () => {
    if (bridge.isLocked()) throw Error(window.StudioI18n.t("AI 正在处理，请稍后操作素材"));
  };
  async function refresh() {
    items = (await api(`${base()}/assets`)).assets;
    if (selectedAsset)
      selectedAsset = items.find((a) => a.id === selectedAsset.id) || null;
    drawGrid();
    await bridge.sync(context().projectId);
  }
  async function open(assetId) {
    checkLock();
    await bridge.prepare();
    projectId = context().projectId;
    if (!el("assetsDialog").open) el("assetsDialog").showModal();
    await refresh();
    if (assetId) await detail(assetId);
  }
  el("assetsKind").innerHTML =
    `<option value="">${window.StudioI18n.html("全部素材")}</option>` +
    Object.entries(kinds)
      .map(([k, name]) => `<option value="${k}">${name}</option>`)
      .join("");
  el("openAssets").onclick = run(() => open());
  el("closeAssets").onclick = () => el("assetsDialog").close();
  el("closeBinding").onclick = () => el("bindingDialog").close();
  for (const id of [
    "assetsSearch",
    "assetsKind",
    "assetsScope",
    "assetsArchived",
  ])
    el(id).addEventListener("input", drawGrid);

  function drawGrid() {
    const query = el("assetsSearch").value.trim().toLowerCase();
    const visible = items.filter(
      (a) =>
        (el("assetsArchived").checked || !a.archived) &&
        (!el("assetsKind").value || a.kind === el("assetsKind").value) &&
        (!el("assetsScope").value || a.scope === el("assetsScope").value) &&
        `${a.name} ${a.description} ${a.tags.join(" ")} ${a.kind === "character" ? a.versions[0].metadata.biography || "" : ""}`
          .toLowerCase()
          .includes(query),
    );
    el("assetsGrid").innerHTML =
      visible
        .map(
          (a) =>
            `<button class="asset-card ${selectedAsset?.id === a.id ? "selected" : ""}" data-asset="${a.id}">${thumb(a)}<strong>${esc(a.name)}</strong><small>${kinds[a.kind]} · ${a.scope === "library" ? window.StudioI18n.t("公共") : window.StudioI18n.t("项目")} · v${a.versions[0].number}${a.archived ? window.StudioI18n.t(" · 已归档") : ""}</small><span>${a.versions[0].confirmed_at ? window.StudioI18n.t("已确认") : a.kind === "image" ? window.StudioI18n.t("待确认") : ""}${a.versions[0].file?.missing ? window.StudioI18n.t(" · 文件缺失") : ""}</span></button>`,
        )
        .join("") ||
      `<p class="field-hint">${window.StudioI18n.html("暂无匹配素材。可新建角色、场景，或上传参考图。现有视频与音频会自动登记。")}</p>`;
  }
  el("assetsGrid").onclick = run(async (event) => {
    const card = event.target.closest("[data-asset]");
    if (card) await detail(card.dataset.asset);
  });

  async function detail(aid) {
    const item = await api(`${base()}/assets/${aid}`);
    selectedAsset = item;
    drawGrid();
    const versionCards = item.versions
      .map((v) => {
        const file = v.file;
        const referencePreviews = (v.metadata.reference_version_ids || [])
          .map((id) => listVersions("image").find((r) => r.id === id))
          .filter(Boolean)
          .map(
            (r) =>
              `<img class="asset-reference-preview" src="${esc(r.file.url)}" alt="${esc(r.name)}" title="${esc(r.name)} · v${r.number}">`,
          )
          .join("");
        const preview = !file
          ? ""
          : file.media_type === "image"
            ? `<img class="asset-preview" src="${esc(file.url)}" alt="${esc(v.name)}">`
            : file.media_type === "video"
              ? `<video class="asset-preview" src="${esc(file.url)}" controls preload="metadata"></video>`
              : `<audio src="${esc(file.url)}" controls preload="metadata"></audio>`;
        const references = v.metadata.reference_version_ids || [];
        return `<article class="asset-version"><h4>v${v.number} · ${esc(v.name)} <small>${date(v.created)}</small></h4>${preview}${referencePreviews ? `<div class="asset-reference-previews">${referencePreviews}</div>` : ""}<p>${esc(v.description)}</p>${item.kind === "character" ? `<section class="character-biography"><h4>${window.StudioI18n.html("角色小传")}</h4><div class="chat-prose">${v.metadata.biography ? window.StudioChatFormat.render(v.metadata.biography, { headingLevels: true }) : `<p class="field-hint">${window.StudioI18n.html("暂无小传")}</p>`}</div></section>` : ""}${file ? `<p class="field-hint">${file.width ? `${file.width} × ${file.height} · ` : ""}${file.duration ? window.StudioI18n.t("{0} 秒 · ", [file.duration.toFixed(2)]) : ""}${(file.size / 1024 / 1024).toFixed(2)} MB${file.missing ? window.StudioI18n.t(" · 文件缺失") : ""}</p>` : ""}${references.length ? `<p>${window.StudioI18n.html("参考：{0}", [references.map((id) => esc(versionName(id))).join("、")])}</p>` : ""}${v.metadata.character_version_id ? `<p>${window.StudioI18n.html("角色：{0}", [esc(versionName(v.metadata.character_version_id))])}</p>` : ""}${v.metadata.source ? `<p class="field-hint">${window.StudioI18n.html("来源：{0}{1}", [esc(v.metadata.source), v.metadata.prompt ? ` · ${esc(v.metadata.prompt)}` : ""])}</p>` : ""}${v.metadata.inputs?.versions?.length ? `<p class="field-hint">${window.StudioI18n.html("生成时参考：{0}；实际图像输入：{1}", [v.metadata.inputs.versions.map((r) => esc(`${r.name} v${r.number}`)).join("、"), esc((v.metadata.inputs.applied || []).join("、") || window.StudioI18n.t("无（仅文本生成）"))])}</p>` : ""}${item.kind === "image" ? `<p>${v.confirmed_at ? window.StudioI18n.t("✓ 已确认 · {0}", [date(v.confirmed_at)]) : `<button class="button small" data-confirm-version="${v.id}" ${item.archived ? "disabled" : ""}>${window.StudioI18n.html("确认此定帧 / 参考图")}</button>`}</p>` : ""}</article>`;
      })
      .join("");
    el("assetDetail").innerHTML =
      `<h3>${esc(item.name)}</h3><p>${kinds[item.kind]} · ${item.scope === "library" ? window.StudioI18n.t("公共素材") : window.StudioI18n.t("当前项目")}</p><div class="asset-actions">${item.managed && !item.archived ? `<button class="button" id="editAsset">${window.StudioI18n.html("编辑为新版本")}</button>` : ""}${`<button class="button" id="archiveAsset">${item.archived ? window.StudioI18n.t("恢复到素材库") : window.StudioI18n.t("归档")}</button>`}<button class="button" id="referenceAsset" data-reference-action data-reference-kind="asset" data-reference-id="${item.id}">${window.StudioI18n.html("引用到 AI")}</button></div><p class="field-hint">${window.StudioI18n.html("镜头固定引用具体版本。编辑会创建新版，旧镜头不会自动改变。")}</p><details class="asset-usage"><summary>${window.StudioI18n.html("使用位置（{0}）", [item.usages.length])}</summary>${item.usages.map((u) => `<p>${u.kind === "shot" ? window.StudioI18n.t("镜头 · {0}{1}", [esc(context().project?.scenes.find((s) => s.id === u.scene_id)?.title || u.scene_id), u.project_id !== context().projectId ? window.StudioI18n.t("（其他项目）") : ""]) : u.kind === "job" ? window.StudioI18n.t("生成任务 · {0}", [esc(u.job_id.slice(0, 8))]) : window.StudioI18n.t("素材版本 · {0}", [esc(u.version_id.slice(0, 8))])}</p>`).join("") || window.StudioI18n.t("尚未引用")}</details>${versionCards}`;
    el("editAsset")?.addEventListener("click", () => editor(item));
    el("archiveAsset")?.addEventListener(
      "click",
      run(async () => {
        checkLock();
        await api(`${base()}/assets/${item.id}/archive`, {
          revision: item.revision,
          archived: !item.archived,
        });
        await refresh();
        await detail(item.id);
      }),
    );
    el("referenceAsset").onclick = () => {
      el("assetsDialog").close();
    };
    el("assetDetail")
      .querySelectorAll("[data-confirm-version]")
      .forEach(
        (button) =>
          (button.onclick = run(async () => {
            checkLock();
            await api(
              `${base()}/asset-versions/${button.dataset.confirmVersion}/confirm`,
              { revision: item.revision },
            );
            await refresh();
            await detail(item.id);
          })),
      );
  }

  let editorItem = null;
  function editor(item) {
    editorItem = item;
    const meta = item?.versions[0].metadata || {};
    const scope = item?.scope || el("assetsScope").value || "project";
    el("assetDetail").innerHTML =
      `<form id="assetEditor"><h3>${item ? window.StudioI18n.t("编辑为新版本") : window.StudioI18n.t("新建创作资产")}</h3><label>${window.StudioI18n.html("类型")}<select name="kind" ${item ? "disabled" : ""}>${(item ? [item.kind] : creativeKinds).map((k) => `<option value="${k}" ${k === item?.kind ? "selected" : ""}>${kinds[k]}</option>`).join("")}</select></label><label>${window.StudioI18n.html("范围")}<select name="scope" ${item ? "disabled" : ""}><option value="project" ${scope === "project" ? "selected" : ""}>${window.StudioI18n.html("当前项目")}</option><option value="library" ${scope === "library" ? "selected" : ""}>${window.StudioI18n.html("公共素材")}</option></select></label><label>${window.StudioI18n.html("名称")}<input name="name" required maxlength="100" value="${esc(item?.name || "")}"></label><label>${window.StudioI18n.html("描述")}<textarea name="description" maxlength="4000" rows="4">${esc(item?.description || "")}</textarea></label><div id="characterBiographyEditor"></div><label>${window.StudioI18n.html("标签（逗号分隔）")}<input name="tags" value="${esc(item?.tags.join(", ") || "")}"></label><label id="lookCharacterField">${window.StudioI18n.html("所属角色")}<select name="character_version_id"><option value="">${window.StudioI18n.html("请选择")}</option>${listVersions(
        "character",
      )
        .map(
          (v) =>
            `<option value="${v.id}" ${meta.character_version_id === v.id ? "selected" : ""}>${esc(v.name)} · v${v.number}</option>`,
        )
        .join(
          "",
        )}</select></label><label id="characterVoiceField">${window.StudioI18n.html("默认音色")}<select name="voice_id"><option value="">${window.StudioI18n.html("不指定")}</option>${items
        .filter((a) => a.kind === "voice")
        .map(
          (a) =>
            `<option value="${esc(a.versions[0].metadata.voice_id)}" ${meta.voice_id === a.versions[0].metadata.voice_id ? "selected" : ""}>${esc(a.name)}</option>`,
        )
        .join(
          "",
        )}</select></label><fieldset><legend>${window.StudioI18n.html("参考图（选定具体版本）")}</legend><div class="asset-ref-options">${listVersions("image")
          .filter((v) => !v.asset.archived)
          .map(
            (v) =>
              `<label><input type="checkbox" name="references" value="${v.id}" ${(meta.reference_version_ids || []).includes(v.id) ? "checked" : ""}>${esc(v.name)} · v${v.number}${v.confirmed_at ? " ✓" : ""}</label>`,
          )
          .join("") ||
        `<p class="field-hint">${window.StudioI18n.html("先上传角色正面、侧面或镜头参考图。")}</p>`}</div></fieldset><div class="asset-actions"><button type="submit" class="button primary">${window.StudioI18n.html("保存{0}", [item ? window.StudioI18n.t("新版本") : ""])}</button><button type="button" id="cancelAssetEditor" class="button">${window.StudioI18n.html("取消")}</button></div></form>`;
    const form = el("assetEditor");
    const biography = window.StudioMarkdownEditor.mount(el("characterBiographyEditor"), {
      value: meta.biography || "", title: "角色小传", maxLength: 20000,
      placeholder: "自由记录角色经历、性格或其他设定。",
    });
    biography.input.name = "biography";
    const updateFields = () => {
      el("characterBiographyEditor").hidden = form.elements.kind.value !== "character";
      el("lookCharacterField").hidden = form.elements.kind.value !== "look";
      el("characterVoiceField").hidden =
        form.elements.kind.value !== "character";
    };
    form.elements.kind.onchange = updateFields;
    updateFields();
    el("cancelAssetEditor").onclick = () =>
      item ? detail(item.id).catch(err) : el("assetDetail").replaceChildren();
    form.onsubmit = (event) => {
      event.preventDefault();
      run(async () => {
        checkLock();
        const values = new FormData(form);
        const kind = item?.kind || values.get("kind");
        const metadata = { reference_version_ids: values.getAll("references") };
        if (kind === "look")
          metadata.character_version_id = values.get("character_version_id");
        if (kind === "character") metadata.biography = values.get("biography");
        if (kind === "character" && values.get("voice_id"))
          metadata.voice_id = values.get("voice_id");
        const payload = {
          kind,
          name: values.get("name"),
          description: values.get("description"),
          scope: item?.scope || values.get("scope"),
          tags: values
            .get("tags")
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          metadata,
          ...(item ? { revision: item.revision } : {}),
        };
        const result = await api(
          `${base()}/assets${item ? `/${item.id}` : ""}`,
          payload,
          item ? "PUT" : "POST",
        );
        await refresh();
        await detail(result.asset_id);
      })();
    };
  }
  el("newAsset").onclick = () => {
    editor(null);
    if (creativeKinds.includes(el("assetsKind").value)) {
      el("assetEditor").elements.kind.value = el("assetsKind").value;
      el("assetEditor").elements.kind.onchange();
    }
  };
  el("uploadAsset").onclick = () => el("assetImageInput").click();
  el("assetImageInput").onchange = run(async () => {
    checkLock();
    const file = el("assetImageInput").files[0];
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) throw Error(window.StudioI18n.t("图片需要在 20MB 以内"));
      const response = await fetch(`${base()}/asset-upload`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
          "X-Asset-Scope": el("assetsScope").value || "project",
        },
        body: file,
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      await refresh();
      await detail(result.asset_id);
    } finally {
      el("assetImageInput").value = "";
    }
  });

  async function openBinding() {
    checkLock();
    await bridge.prepare();
    const shot = currentShot();
    if (!shot) throw Error(window.StudioI18n.t("先选择一个镜头"));
    items = (await api(`${base()}/assets`)).assets;
    renderBinding(shot);
  }
  function renderBinding(shot) {
    const b = context().project.shot_bindings?.[shot.id] || {};
    // Preserve pinned history even when a shared asset's newest version is elsewhere.
    for (const pinned of context().project.bound_asset_versions || []) {
      const asset = items.find((a) => a.id === pinned.asset_id);
      if (asset && !asset.versions.some((v) => v.id === pinned.id))
        asset.versions.push(pinned);
    }
    const options = (kind, selected) =>
      `<option value="">${window.StudioI18n.html("不指定")}</option>` +
      listVersions(kind)
        .filter((v) => !v.asset.archived || v.id === selected)
        .map(
          (v) =>
            `<option value="${v.id}" ${v.id === selected ? "selected" : ""}>${esc(v.name)} · v${v.number}${v.confirmed_at ? window.StudioI18n.t(" ✓ 已确认") : ""}</option>`,
        )
        .join("");
    el("bindingTitle").textContent = window.StudioI18n.t("{0} · 镜头素材", [shot.title]);
    const characters = items.filter(
      (a) =>
        a.kind === "character" &&
        (!a.archived ||
          b.characters?.some((c) =>
            a.versions.some((v) => v.id === c.version_id),
          )),
    );
    const charRows = characters
      .map((a) => {
        const existing = b.characters?.find((c) =>
          a.versions.some((v) => v.id === c.version_id),
        );
        const looks = listVersions("look").filter((v) =>
          a.versions.some((c) => c.id === v.metadata.character_version_id),
        );
        return `<div class="binding-character"><label><input type="checkbox" name="character" value="${a.id}" ${existing ? "checked" : ""}>${esc(a.name)}</label><select data-character-version="${a.id}" aria-label="${window.StudioI18n.html("{0}版本", [esc(a.name)])}">${a.versions.map((v) => `<option value="${v.id}" ${v.id === existing?.version_id ? "selected" : ""}>v${v.number} · ${esc(v.name)}</option>`).join("")}</select><select data-character-look="${a.id}" aria-label="${window.StudioI18n.html("{0}造型", [esc(a.name)])}"><option value="">${window.StudioI18n.html("不指定造型")}</option>${looks.map((v) => `<option value="${v.id}" ${v.id === existing?.look_version_id ? "selected" : ""}>${esc(v.name)} · v${v.number}</option>`).join("")}</select></div>`;
      })
      .join("");
    el("bindingForm").innerHTML =
      `<p class="field-hint">${window.StudioI18n.html("绑定固定版本。更新角色不会自动替换此镜头；可在版本选择中主动升级。")}</p><fieldset><legend>${window.StudioI18n.html("出场角色与造型")}</legend>${charRows || `<p>${window.StudioI18n.html("暂无角色，请先在素材库新建。")}</p>`}</fieldset><label>${window.StudioI18n.html("场景")}<select name="location_version_id">${options("location", b.location_version_id)}</select></label><label>${window.StudioI18n.html("风格")}<select name="style_version_id">${options("style", b.style_version_id)}</select></label><fieldset><legend>${window.StudioI18n.html("道具")}</legend>${listVersions("prop")
          .filter((v) => !v.asset.archived)
          .map(
            (v) =>
              `<label><input name="props" type="checkbox" value="${v.id}" ${(b.prop_version_ids || []).includes(v.id) ? "checked" : ""}>${esc(v.name)} · v${v.number}</label>`,
          )
          .join("") || window.StudioI18n.t("暂无道具")}</fieldset><label>${window.StudioI18n.html("镜头定帧")}<select name="frame_version_id">${options("image", b.frame_version_id)}</select></label><div id="bindingFramePreview"></div><label>${window.StudioI18n.html("生成方式")}<select name="mode"><option value="text" ${b.mode !== "first_frame" ? "selected" : ""}>${window.StudioI18n.html("仅文本生成（图片不传入后端）")}</option><option value="first_frame" ${b.mode === "first_frame" ? "selected" : ""}>${window.StudioI18n.html("首帧生成（需要已确认定帧与支持的后端）")}</option></select></label><p class="field-hint">${context().generatorCapabilities.includes("first_frame") ? window.StudioI18n.t("当前后端已声明首帧输入。角色参考图用于整理定帧，当前不会作为独立身份参考传入。") : window.StudioI18n.t("当前后端只支持文本输入。仍可准备参考与确认定帧；选择首帧模式后，生成将等待适配器支持。")}</p><div class="asset-actions"><button type="submit" class="button primary">${window.StudioI18n.html("保存镜头绑定")}</button><button type="button" id="bindingLibrary" class="button">${window.StudioI18n.html("管理素材")}</button></div>`;
    const form = el("bindingForm");
    const preview = () => {
      const v = listVersions("image").find(
        (v) => v.id === form.elements.frame_version_id.value,
      );
      el("bindingFramePreview").innerHTML = v
        ? `<img class="binding-frame-preview" src="${esc(v.file.url)}" alt="${window.StudioI18n.html("镜头定帧")}"><p>${v.confirmed_at ? window.StudioI18n.t("✓ 此版本已确认") : `<button type="button" id="confirmBindingFrame" class="button">${window.StudioI18n.html("检查画面并确认此版本")}</button>`}</p>`
        : "";
      el("confirmBindingFrame")?.addEventListener(
        "click",
        run(async () => {
          checkLock();
          await api(`${base()}/asset-versions/${v.id}/confirm`, {
            revision: v.asset.revision,
          });
          v.confirmed_at = Date.now() / 1000;
          v.asset.versions.find((r) => r.id === v.id).confirmed_at =
            v.confirmed_at;
          preview();
          await bridge.sync(context().projectId);
        }, "bindingError"),
      );
    };
    form.elements.frame_version_id.onchange = preview;
    preview();
    el("bindingLibrary").onclick = () => {
      el("bindingDialog").close();
      open().catch(err);
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      run(async () => {
        checkLock();
        const prepared = await bridge.prepare();
        const binding = {
          characters: [],
          prop_version_ids: [],
          mode: form.elements.mode.value,
        };
        form.querySelectorAll('[name="character"]:checked').forEach((input) => {
          const value = {
            version_id: form.querySelector(
              `[data-character-version="${input.value}"]`,
            ).value,
          };
          const look = form.querySelector(
            `[data-character-look="${input.value}"]`,
          ).value;
          if (look) value.look_version_id = look;
          binding.characters.push(value);
        });
        for (const key of [
          "location_version_id",
          "style_version_id",
          "frame_version_id",
        ])
          if (form.elements[key].value) binding[key] = form.elements[key].value;
        binding.prop_version_ids = new FormData(form).getAll("props");
        await api(
          `${base()}/scenes/${shot.id}/bindings`,
          { revision: prepared.revision, binding },
          "PUT",
        );
        await bridge.sync(prepared.project_id);
        el("bindingDialog").close();
        toast(window.StudioI18n.t("已固定镜头素材版本"));
      }, "bindingError")();
    };
    el("bindingError").textContent = "";
    el("bindingDialog").showModal();
  }

  function applyLibrary() {
    libraryOpen =
      window.StudioWorkspaceLayout.getState().libraryTab === "assets";
    el("assetLibrary").hidden = !libraryOpen;
    if (libraryOpen) {
      el("sceneList").hidden = true;
      el("mediaLibrary").hidden = true;
      el("storyLibraryTab").classList.remove("selected");
      el("mediaLibraryTab").classList.remove("selected");
    } else {
      const tab = window.StudioWorkspaceLayout.getState().libraryTab;
      el("sceneList").hidden = tab !== "story";
      el("mediaLibrary").hidden = tab !== "media";
    }
    el("assetLibraryTab").classList.toggle("selected", libraryOpen);
  }
  el("assetLibraryTab").onclick = () => {
    window.StudioWorkspaceLayout.setLibraryTab("assets");
    applyLibrary();
    render();
  };
  for (const id of ["storyLibraryTab", "mediaLibraryTab", "navScenes"])
    el(id).addEventListener("click", () => {
      libraryOpen = false;
      applyLibrary();
    });
  function render() {
    const ctx = context();
    if (!ctx.project) return;
    if (projectId && projectId !== ctx.projectId) {
      el("assetsDialog").close();
      el("bindingDialog").close();
      selectedAsset = null;
    }
    projectId = ctx.projectId;
    const assets = ctx.project.assets || [];
    const next = JSON.stringify([
      ctx.projectId,
      ctx.selected,
      assets,
      ctx.project.shot_bindings,
      bridge.isLocked(),
    ]);
    if (next !== signature) {
      signature = next;
      el("assetLibrary").innerHTML =
        `<button class="button small" id="browseAssets">${window.StudioI18n.html("浏览全部素材")}</button>${assets
            .filter((a) => !a.archived)
            .map(
              (a) =>
                `<article class="asset-inline" data-asset-reference="${a.id}" draggable="true"><button data-open-asset="${a.id}">${thumb(a)}<span><strong>${esc(a.name)}</strong><small>${kinds[a.kind]} · v${a.versions[0].number}</small></span></button><button data-reference-action data-reference-kind="asset" data-reference-id="${a.id}" aria-label="${window.StudioI18n.html("引用素材 {0}", [esc(a.name)])}" title="${window.StudioI18n.html("引用到 AI")}">↗</button></article>`,
            )
            .join("") ||
          `<p class="field-hint">${window.StudioI18n.html("暂无素材，先上传参考图或新建角色。")}</p>`}`;
      const shot = currentShot(),
        binding = ctx.project.shot_bindings?.[ctx.selected];
      const count = binding?.characters?.length || 0;
      const frame = binding?.frame_version_id;
      let frameVersion = ctx.project.bound_asset_versions?.find(
        (v) => v.id === frame,
      );
      for (const a of assets)
        frameVersion ||= a.versions.find((v) => v.id === frame);
      const pinned = ctx.project.bound_asset_versions || [];
      const used = new Set([
        binding?.frame_version_id,
        binding?.location_version_id,
        binding?.style_version_id,
        ...(binding?.prop_version_ids || []),
        ...(binding?.characters || []).flatMap((c) => [
          c.version_id,
          c.look_version_id,
        ]),
      ]);
      const outdated = pinned.filter(
        (v) =>
          used.has(v.id) &&
          assets.some(
            (a) => a.id === v.asset_id && a.current_version_id !== v.id,
          ),
      );
      const notice = outdated.length
        ? window.StudioI18n.t(" · {0} 项有新版，可复核", [outdated.length])
        : "";
      const text = !binding
        ? window.StudioI18n.t("先关联角色、场景与镜头定帧")
        : window.StudioI18n.t("{0} 个角色 · {1} · {2}", [count, frame ? (frameVersion?.confirmed_at ? window.StudioI18n.t("定帧已确认") : window.StudioI18n.t("定帧待确认 / 历史版本")) : window.StudioI18n.t("未选定帧"), binding.mode === "first_frame" ? window.StudioI18n.t("首帧生成") : window.StudioI18n.t("仅文本生成")]);
      for (const id of ["shotAssetsSummary", "generationAssetsSummary"])
        el(id).innerHTML = shot
          ? `<span>${esc(shot.title)} · ${text}${notice}</span><button class="button small" data-open-binding ${bridge.isLocked() ? "disabled" : ""}>${window.StudioI18n.html("镜头素材")}</button>`
          : "";
    }
    applyLibrary();
  }
  document.addEventListener("click", (event) => {
    const button = event.target.closest(
      "[data-open-binding],[data-open-asset],#browseAssets",
    );
    if (!button) return;
    if (button.hasAttribute("data-open-binding"))
      openBinding().catch((e) => {
        err(e, "bindingError");
        toast(e.message, true);
      });
    else open(button.dataset.openAsset).catch((e) => toast(e.message, true));
  });
  window.StudioReferences.registerType("asset", {
    get label() { return window.StudioI18n.t("素材"); },
    locate: (node) =>
      node.closest("[data-asset-reference]")?.dataset.assetReference ||
      node.closest('[data-reference-kind="asset"]')?.dataset.referenceId,
    resolve: (id, workspace) => {
      const a = workspace.project?.assets?.find((a) => a.id === id);
      return a ? { title: a.name } : null;
    },
  });
  window.addEventListener("workspace-state", render);
  window.addEventListener("language-change", () => {
    signature="";
    const kind=el("assetsKind").value;
    el("assetsKind").innerHTML=`<option value="">${window.StudioI18n.html("全部素材")}</option>`+Object.entries(kinds).map(([k,label])=>`<option value="${k}">${label}</option>`).join("");
    el("assetsKind").value=kind;
    drawGrid();render();
    if(el("bindingDialog").open && currentShot()){window.StudioI18n.preserve(el("bindingForm"),()=>renderBinding(currentShot()));el("bindingForm").elements.frame_version_id.onchange();}
    if(el("assetsDialog").open){
      if(el("assetEditor")){window.StudioI18n.preserve(el("assetDetail"),()=>editor(editorItem));el("assetEditor").elements.kind.onchange();}
      else if(selectedAsset)detail(selectedAsset.id).catch(err);
    }
  });
  window.StudioAssets = { applyLibrary, open, openBinding };
  render();
})();
