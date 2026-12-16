"use strict";

const entriesEl = document.getElementById("entries");
const statusEl = document.getElementById("status");
const breadcrumbsEl = document.getElementById("breadcrumbs");
const upBtn = document.getElementById("up-btn");
const dropZoneEl = document.getElementById("drop-zone");
const uploadLabel = document.getElementById("upload-label");
const uploadInput = document.getElementById("upload-input");
const uploadProgressEl = document.getElementById("upload-progress");
const uploadProgressTextEl = document.getElementById("upload-progress-text");
const uploadProgressBarEl = document.getElementById("upload-progress-bar");

let currentRoot = null;
let currentPath = "";
let activePlayer = null;
let uploading = false;

function formatSize(bytes) {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "mkv", "ogv"]);

function getMediaKind(name) {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (VIDEO_EXTS.has(ext)) return "video";
  return null;
}

function streamUrl(rootId, path) {
  return `/api/stream?root=${encodeURIComponent(rootId)}&path=${encodeURIComponent(path)}`;
}

function closeActivePlayer() {
  if (!activePlayer) return;
  activePlayer.media.pause();
  activePlayer.media.removeAttribute("src");
  activePlayer.media.load();
  activePlayer.row.remove();
  activePlayer.button.innerHTML = '<i class="icon-play" aria-hidden="true"></i>';
  activePlayer.button.title = "Play";
  activePlayer.button.setAttribute("aria-label", "Play");
  activePlayer.button.classList.remove("active");
  if (activePlayer.item) activePlayer.item.classList.remove("is-playing");
  activePlayer = null;
}

function setStatus(title, detail = "", { error = false } = {}) {
  if (!title) {
    statusEl.hidden = true;
    statusEl.innerHTML = "";
    statusEl.className = "status";
    return;
  }
  statusEl.hidden = false;
  statusEl.className = `status${error ? " status-error" : ""}`;
  statusEl.innerHTML = "";

  const titleEl = document.createElement("span");
  titleEl.className = "status-title";
  titleEl.textContent = title;
  statusEl.appendChild(titleEl);

  if (detail) {
    const detailEl = document.createElement("span");
    detailEl.className = "status-detail";
    detailEl.textContent = detail;
    statusEl.appendChild(detailEl);
  }
}

function renderBreadcrumbs() {
  breadcrumbsEl.innerHTML = "";

  if (!currentRoot) {
    upBtn.hidden = true;
    uploadLabel.hidden = true;

    const current = document.createElement("span");
    current.className = "current";
    current.textContent = "Folders";
    breadcrumbsEl.appendChild(current);
    return;
  }

  upBtn.hidden = false;
  uploadLabel.hidden = false;

  const rootCrumb = document.createElement("button");
  rootCrumb.type = "button";
  rootCrumb.textContent = "Folders";
  rootCrumb.addEventListener("click", () => openRootList());
  breadcrumbsEl.appendChild(rootCrumb);

  addSep();

  const segments = currentPath ? currentPath.split("/") : [];
  if (segments.length === 0) {
    const current = document.createElement("span");
    current.className = "current";
    current.textContent = currentRoot.name;
    breadcrumbsEl.appendChild(current);
    return;
  }

  const rootNameCrumb = document.createElement("button");
  rootNameCrumb.type = "button";
  rootNameCrumb.textContent = currentRoot.name;
  rootNameCrumb.addEventListener("click", () => openFolder(currentRoot, ""));
  breadcrumbsEl.appendChild(rootNameCrumb);

  let acc = "";
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    acc = acc ? `${acc}/${segment}` : segment;
    const pathAtSegment = acc;
    addSep();

    if (i === segments.length - 1) {
      const current = document.createElement("span");
      current.className = "current";
      current.textContent = segment;
      breadcrumbsEl.appendChild(current);
    } else {
      const crumb = document.createElement("button");
      crumb.type = "button";
      crumb.textContent = segment;
      crumb.addEventListener("click", () => openFolder(currentRoot, pathAtSegment));
      breadcrumbsEl.appendChild(crumb);
    }
  }

  function addSep() {
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "/";
    breadcrumbsEl.appendChild(sep);
  }
}

async function openRootList() {
  closeActivePlayer();
  currentRoot = null;
  currentPath = "";
  renderBreadcrumbs();
  setStatus("Loading…");
  entriesEl.innerHTML = "";
  try {
    const res = await fetch("/api/folders");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const roots = await res.json();
    if (roots.length === 0) {
      setStatus("No shared folders", "Add a folder in the desktop app to start sharing.");
      return;
    }
    setStatus(null);
    for (const root of roots) {
      entriesEl.appendChild(makeRootEntryEl(root));
    }
  } catch (err) {
    setStatus("Couldn't load folders", err.message, { error: true });
  }
}

async function openFolder(root, path) {
  closeActivePlayer();
  currentRoot = root;
  currentPath = path;
  renderBreadcrumbs();
  setStatus("Loading…");
  entriesEl.innerHTML = "";
  try {
    const url = `/api/browse?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(path)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const entries = await res.json();
    if (entries.length === 0) {
      setStatus("This folder is empty", "Upload files here or add them on the host device.");
      return;
    }
    setStatus(null);
    for (const entry of entries) {
      if (entry.is_dir) {
        entriesEl.appendChild(
          makeDirEntryEl(root, entry)
        );
      } else {
        entriesEl.appendChild(
          makeFileEntryEl(root, entry)
        );
      }
    }
  } catch (err) {
    setStatus("Couldn't load this folder", err.message, { error: true });
  }
}

async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (_) {
      // fall back below
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "absolute";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  document.body.removeChild(textarea);
}

function makeClickableRow(onActivate) {
  const row = document.createElement("div");
  row.className = "entry clickable entry-dir";
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  row.addEventListener("click", onActivate);
  row.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onActivate();
    }
  });
  return row;
}

function makeRootEntryEl(root) {
  const li = document.createElement("li");
  const row = makeClickableRow(() => openFolder(root, ""));

  const iconEl = document.createElement("i");
  iconEl.className = "icon icon-folder";
  iconEl.setAttribute("aria-hidden", "true");

  const nameEl = document.createElement("span");
  nameEl.className = "name";
  nameEl.textContent = root.name;

  row.append(iconEl, nameEl);
  li.appendChild(row);
  return li;
}

function makeDirEntryEl(root, entry) {
  const li = document.createElement("li");
  const row = makeClickableRow(() => openFolder(root, entry.path));

  const iconEl = document.createElement("i");
  iconEl.className = "icon icon-folder";
  iconEl.setAttribute("aria-hidden", "true");

  const nameEl = document.createElement("span");
  nameEl.className = "name";
  nameEl.textContent = entry.name;
  nameEl.title = entry.name;

  row.append(iconEl, nameEl);
  li.appendChild(row);
  return li;
}

function makeFileEntryEl(root, entry) {
  const li = document.createElement("li");
  const row = document.createElement("div");
  row.className = "entry";

  const mediaKind = getMediaKind(entry.name);

  const iconEl = document.createElement("i");
  iconEl.className = "icon";
  iconEl.setAttribute("aria-hidden", "true");
  if (mediaKind === "audio") {
    iconEl.classList.add("icon-file-audio");
  } else if (mediaKind === "video") {
    iconEl.classList.add("icon-file-video");
  } else {
    iconEl.classList.add("icon-doc");
  }

  const nameEl = document.createElement("span");
  nameEl.className = "name";
  nameEl.textContent = entry.name;
  nameEl.title = entry.name;

  const sizeEl = document.createElement("span");
  sizeEl.className = "size";
  sizeEl.textContent = formatSize(entry.size);

  row.append(iconEl, nameEl, sizeEl);

  const actions = document.createElement("div");
  actions.className = "actions";

  const downloadLink = document.createElement("a");
  downloadLink.className = "action-btn";
  downloadLink.innerHTML = '<i class="icon-download" aria-hidden="true"></i>';
  downloadLink.title = "Download";
  downloadLink.setAttribute("aria-label", `Download ${entry.name}`);
  downloadLink.href = `/api/download?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(entry.path)}`;
  downloadLink.download = entry.name;
  actions.appendChild(downloadLink);

  if (mediaKind) {
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "action-btn";
    playBtn.innerHTML = '<i class="icon-play" aria-hidden="true"></i>';
    playBtn.title = "Play";
    playBtn.setAttribute("aria-label", `Play ${entry.name}`);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "action-btn";
    copyBtn.innerHTML = '<i class="icon-link" aria-hidden="true"></i>';
    copyBtn.title = "Copy link";
    copyBtn.setAttribute("aria-label", `Copy link to ${entry.name}`);

    const mediaUrl = streamUrl(root.id, entry.path);
    const absoluteUrl = new URL(mediaUrl, window.location.origin).toString();

    playBtn.addEventListener("click", () => {
      if (activePlayer && activePlayer.button === playBtn) {
        closeActivePlayer();
        return;
      }

      closeActivePlayer();

      const playerRow = document.createElement("div");
      playerRow.className = "player-row";

      const media = document.createElement(mediaKind);
      media.controls = true;
      media.preload = "metadata";
      media.src = mediaUrl;
      media.autoplay = true;
      media.addEventListener("error", () => {
        setStatus("Couldn't play file", `"${entry.name}" may not be supported by this browser.`, { error: true });
      });

      playerRow.appendChild(media);
      li.appendChild(playerRow);
      li.classList.add("is-playing");

      playBtn.innerHTML = '<i class="icon-stop" aria-hidden="true"></i>';
      playBtn.title = "Stop";
      playBtn.setAttribute("aria-label", `Stop ${entry.name}`);
      playBtn.classList.add("active");
      activePlayer = { media, row: playerRow, button: playBtn, item: li };
    });

    copyBtn.addEventListener("click", async () => {
      try {
        await copyText(absoluteUrl);
        copyBtn.title = "Copied!";
        copyBtn.setAttribute("aria-label", "Link copied");
        setTimeout(() => {
          copyBtn.title = "Copy link";
          copyBtn.setAttribute("aria-label", `Copy link to ${entry.name}`);
        }, 1200);
      } catch (err) {
        setStatus("Couldn't copy link", err.message, { error: true });
      }
    });

    actions.append(playBtn, copyBtn);
  }

  row.appendChild(actions);

  li.appendChild(row);
  return li;
}

upBtn.addEventListener("click", () => {
  if (!currentRoot) return;
  if (!currentPath) {
    openRootList();
    return;
  }
  const parts = currentPath.split("/");
  parts.pop();
  openFolder(currentRoot, parts.join("/"));
});

function showUploadProgress(text, ratio) {
  uploadProgressEl.hidden = false;
  uploadProgressTextEl.textContent = text;
  const percent = Math.max(0, Math.min(100, ratio * 100));
  uploadProgressBarEl.style.width = `${percent}%`;
}

function hideUploadProgress() {
  uploadProgressEl.hidden = true;
  uploadProgressBarEl.style.width = "0%";
  uploadProgressTextEl.textContent = "";
}

function uploadFile(root, path, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    formData.append("file", file, file.name);

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded, event.total);
      }
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`HTTP ${xhr.status}`));
      }
    });

    xhr.addEventListener("error", () => reject(new Error("Network error")));
    xhr.addEventListener("abort", () => reject(new Error("Upload aborted")));

    const url = `/api/upload?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(path)}`;
    xhr.open("POST", url);
    xhr.send(formData);
  });
}

async function uploadFiles(files) {
  if (!currentRoot || files.length === 0 || uploading) return;
  uploading = true;

  const root = currentRoot;
  const path = currentPath;
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let completedBytes = 0;

  uploadLabel.hidden = true;
  setStatus(null);

  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const fileNumber = i + 1;

      showUploadProgress(
        `Uploading ${fileNumber}/${files.length}: ${file.name} (0%)`,
        totalBytes > 0 ? completedBytes / totalBytes : i / files.length,
      );

      await uploadFile(root, path, file, (loaded, total) => {
        const fileRatio = total > 0 ? loaded / total : 0;
        const overallRatio = totalBytes > 0
          ? (completedBytes + Math.min(loaded, total)) / totalBytes
          : (i + fileRatio) / files.length;

        showUploadProgress(
          `Uploading ${fileNumber}/${files.length}: ${file.name} (${Math.round(fileRatio * 100)}%)`,
          overallRatio,
        );
      });

      completedBytes += file.size;
      showUploadProgress(
        `Uploading ${fileNumber}/${files.length}: ${file.name} (100%)`,
        totalBytes > 0 ? completedBytes / totalBytes : fileNumber / files.length,
      );
    }

    hideUploadProgress();
    await openFolder(root, path);
  } catch (err) {
    hideUploadProgress();
    setStatus("Couldn't upload file", err.message, { error: true });
  } finally {
    uploading = false;
    uploadInput.value = "";
    uploadLabel.hidden = !currentRoot;
  }
}

uploadInput.addEventListener("change", async () => {
  if (!currentRoot || uploadInput.files.length === 0) return;
  const files = Array.from(uploadInput.files);
  await uploadFiles(files);
});

let dragDepth = 0;

function setDragActive(active) {
  dropZoneEl.classList.toggle("drag-active", active);
}

dropZoneEl.addEventListener("dragenter", (event) => {
  if (!currentRoot || uploading || !event.dataTransfer?.types?.includes("Files")) return;
  event.preventDefault();
  dragDepth += 1;
  setDragActive(true);
});

dropZoneEl.addEventListener("dragover", (event) => {
  if (!currentRoot || uploading || !event.dataTransfer?.types?.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  setDragActive(true);
});

dropZoneEl.addEventListener("dragleave", (event) => {
  if (!currentRoot) return;
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setDragActive(false);
});

dropZoneEl.addEventListener("drop", async (event) => {
  if (!currentRoot) return;
  event.preventDefault();
  dragDepth = 0;
  setDragActive(false);
  const files = Array.from(event.dataTransfer?.files || []);
  if (files.length === 0) return;
  await uploadFiles(files);
});

openRootList();
