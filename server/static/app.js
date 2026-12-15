"use strict";

const entriesEl = document.getElementById("entries");
const statusEl = document.getElementById("status");
const breadcrumbsEl = document.getElementById("breadcrumbs");
const upBtn = document.getElementById("up-btn");
const uploadLabel = document.getElementById("upload-label");
const uploadInput = document.getElementById("upload-input");
const uploadProgressEl = document.getElementById("upload-progress");
const uploadProgressTextEl = document.getElementById("upload-progress-text");
const uploadProgressBarEl = document.getElementById("upload-progress-bar");

let currentRoot = null;
let currentPath = "";

function formatSize(bytes) {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function setStatus(text) {
  if (text) {
    statusEl.textContent = text;
    statusEl.hidden = false;
  } else {
    statusEl.hidden = true;
  }
}

function renderBreadcrumbs() {
  breadcrumbsEl.innerHTML = "";

  const rootCrumb = document.createElement("button");
  rootCrumb.textContent = "Folders";
  rootCrumb.addEventListener("click", () => openRootList());
  breadcrumbsEl.appendChild(rootCrumb);

  if (!currentRoot) {
    upBtn.hidden = true;
    uploadLabel.hidden = true;
    return;
  }

  addSep();
  const rootNameCrumb = document.createElement("button");
  rootNameCrumb.textContent = currentRoot.name;
  rootNameCrumb.addEventListener("click", () => openFolder(currentRoot, ""));
  breadcrumbsEl.appendChild(rootNameCrumb);

  const segments = currentPath ? currentPath.split("/") : [];
  let acc = "";
  for (const segment of segments) {
    acc = acc ? `${acc}/${segment}` : segment;
    const pathAtSegment = acc;
    addSep();
    const crumb = document.createElement("button");
    crumb.textContent = segment;
    crumb.addEventListener("click", () => openFolder(currentRoot, pathAtSegment));
    breadcrumbsEl.appendChild(crumb);
  }

  upBtn.hidden = false;
  uploadLabel.hidden = false;

  function addSep() {
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "/";
    breadcrumbsEl.appendChild(sep);
  }
}

async function openRootList() {
  currentRoot = null;
  currentPath = "";
  renderBreadcrumbs();
  setStatus("Loading...");
  entriesEl.innerHTML = "";
  try {
    const res = await fetch("/api/folders");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const roots = await res.json();
    if (roots.length === 0) {
      setStatus("No shared folders. Add a folder in the desktop app.");
      return;
    }
    setStatus(null);
    for (const root of roots) {
      entriesEl.appendChild(
        makeEntryEl({
          icon: "📁",
          name: root.name,
          sizeText: "",
          onClick: () => openFolder(root, ""),
        })
      );
    }
  } catch (err) {
    setStatus(`Failed to load folder list: ${err.message}`);
  }
}

async function openFolder(root, path) {
  currentRoot = root;
  currentPath = path;
  renderBreadcrumbs();
  setStatus("Loading...");
  entriesEl.innerHTML = "";
  try {
    const url = `/api/browse?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(path)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const entries = await res.json();
    if (entries.length === 0) {
      setStatus("Folder is empty.");
      return;
    }
    setStatus(null);
    for (const entry of entries) {
      if (entry.is_dir) {
        entriesEl.appendChild(
          makeEntryEl({
            icon: "📁",
            name: entry.name,
            sizeText: "",
            onClick: () => openFolder(root, entry.path),
          })
        );
      } else {
        const downloadUrl = `/api/download?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(entry.path)}`;
        entriesEl.appendChild(
          makeEntryEl({
            icon: "📄",
            name: entry.name,
            sizeText: formatSize(entry.size),
            href: downloadUrl,
          })
        );
      }
    }
  } catch (err) {
    setStatus(`Failed to load folder contents: ${err.message}`);
  }
}

function makeEntryEl({ icon, name, sizeText, href, onClick }) {
  const row = document.createElement(href ? "a" : "div");
  row.className = "entry";
  if (href) {
    row.href = href;
  } else {
    row.setAttribute("role", "button");
  }
  if (onClick) {
    row.addEventListener("click", onClick);
  }

  const iconEl = document.createElement("span");
  iconEl.className = "icon";
  iconEl.textContent = icon;
  row.appendChild(iconEl);

  const nameEl = document.createElement("span");
  nameEl.className = "name";
  nameEl.textContent = name;
  row.appendChild(nameEl);

  if (sizeText) {
    const sizeEl = document.createElement("span");
    sizeEl.className = "size";
    sizeEl.textContent = sizeText;
    row.appendChild(sizeEl);
  }

  const li = document.createElement("li");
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

uploadInput.addEventListener("change", async () => {
  if (!currentRoot || uploadInput.files.length === 0) return;

  const root = currentRoot;
  const path = currentPath;
  const files = Array.from(uploadInput.files);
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
    setStatus(`Failed to upload file: ${err.message}`);
  } finally {
    uploadInput.value = "";
    uploadLabel.hidden = !currentRoot;
  }
});

openRootList();
