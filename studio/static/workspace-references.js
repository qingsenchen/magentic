"use strict";

/** Built-in workspace adapters. Add new element types without editing chat.js. */
(() => {
  const register = window.StudioReferences.registerType;
  const title = (item) => (item ? { title: item.title } : null);

  register("image_layer", {
    get label() { return window.StudioI18n.t("图层"); },
    locate: node => node.closest('[data-reference-kind="image_layer"]')?.dataset.referenceId,
    resolve: (id,workspace) => {const layer=workspace.image?.layers.find(l=>l.id===id);return layer?{title:layer.name}:null;},
  });
  register("image_material", {
    get label() { return window.StudioI18n.t("素材"); },
    locate: node => node.closest('[data-reference-kind="image_material"]')?.dataset.referenceId,
    resolve: (id,workspace) => {const file=window.StudioImageLibrary?.files(workspace.projectId).find(f=>f.id===id);return file?{title:file.name}:null;},
  });
  register("image_canvas", {
    get label() { return window.StudioI18n.t("画布"); },
    locate: (node,workspace) => node.closest('#imageCanvasReference') ? workspace.projectId : null,
    resolve: (id,workspace) => id===workspace.projectId&&workspace.project?.project_type==="image"?{title:workspace.project.name}:null,
  });
  register("project", {
    get label() { return window.StudioI18n.t("项目"); },
    locate: (node, workspace) =>
      node.closest("#chatContext") ? workspace.projectId : null,
    resolve: (id, workspace) =>
      id === workspace.projectId ? { title: workspace.project?.name } : null,
  });

  register("source_audio", {
    get label() { return window.StudioI18n.t("原声"); },
    locate: (node) => node.closest("#sourceTrack [data-scene]")?.dataset.scene,
    resolve: (id, workspace) =>
      title(workspace.project?.scenes.find((scene) => scene.id === id)),
  });

  register("dialogue", {
    get label() { return window.StudioI18n.t("对白"); },
    locate: (node) =>
      node.closest('[data-reference-kind="dialogue"]')?.dataset.referenceId,
    resolve: (id, workspace) =>
      title(workspace.project?.audio_clips.find((clip) => clip.id === id)),
  });

  register("scene", {
    get label() { return window.StudioI18n.t("分镜"); },
    locate(node, workspace) {
      if (node.closest("#referencePreview")) return workspace.selected;
      if (node.closest("#sourceTrack")) return null;
      return node.closest("[data-scene]")?.dataset.scene;
    },
    resolve: (id, workspace) =>
      title(workspace.project?.scenes.find((scene) => scene.id === id)),
  });
})();
