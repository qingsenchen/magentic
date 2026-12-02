"use strict";

/** Built-in workspace adapters. Add new element types without editing chat.js. */
(() => {
  const register = window.StudioReferences.registerType;
  const title = (item) => (item ? { title: item.title } : null);

  register("project", {
    label: "项目",
    locate: (node, workspace) =>
      node.closest("#chatContext") ? workspace.projectId : null,
    resolve: (id, workspace) =>
      id === workspace.projectId ? { title: workspace.project?.name } : null,
  });

  register("source_audio", {
    label: "原声",
    locate: (node) => node.closest("#sourceTrack [data-scene]")?.dataset.scene,
    resolve: (id, workspace) =>
      title(workspace.project?.scenes.find((scene) => scene.id === id)),
  });

  register("dialogue", {
    label: "对白",
    locate: (node) =>
      node.closest('[data-reference-kind="dialogue"]')?.dataset.referenceId,
    resolve: (id, workspace) =>
      title(workspace.project?.audio_clips.find((clip) => clip.id === id)),
  });

  register("scene", {
    label: "分镜",
    locate(node, workspace) {
      if (node.closest("#referencePreview")) return workspace.selected;
      if (node.closest("#sourceTrack")) return null;
      return node.closest("[data-scene]")?.dataset.scene;
    },
    resolve: (id, workspace) =>
      title(workspace.project?.scenes.find((scene) => scene.id === id)),
  });
})();
