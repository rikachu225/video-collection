/**
 * Video Collection - Frontend Application
 * Single-page app for browsing, playing, and managing video collections.
 */

// ── Video Prefetch Cache ────────────────────────────────────
// Background-fetches videos into Blob URLs so workspace opens instantly.
// Memory is freed when workspace closes or user navigates away.
const prefetchCache = {
  MAX_BYTES: 1024 ** 3,   // most to hold at once; a bigger folder streams on demand instead
  START_DELAY: 1500,      // ms on a folder before fetching, so clicking through costs nothing

  _blobs: new Map(),      // path → blobUrl
  _bytes: 0,              // size of everything in _blobs
  _full: false,           // budget reached: fetch no more until the next flush
  _pending: new Map(),    // path → AbortController
  _queue: [],             // paths waiting to be fetched
  _run: 0,                // bumped by flush(); a downloader from an older run stops itself
  _active: false,         // is the current run's downloader going (or about to start)?
  _currentContext: null,  // "theater" | folderKey — invalidated on navigation

  /**
   * Start prefetching a list of video paths in the background.
   * Fetches one at a time to avoid HDD seek thrashing.
   * @param {string[]} paths - Video paths to prefetch
   * @param {string} context - Cache context key (e.g. "theater" or folder path)
   * @param {number} [totalBytes] - Their combined size, when known. Over budget = fetch none:
   *   the workspace's instant start needs every clip, so part of a huge folder buys nothing.
   */
  warm(paths, context, totalBytes = 0) {
    // If context changed, flush old cache (user navigated to different view)
    if (context !== this._currentContext) {
      this.flush();
      this._currentContext = context;
    }
    if (this._full || totalBytes > this.MAX_BYTES) return;
    // Queue only paths not already cached or in-flight
    for (const path of paths) {
      if (!this._blobs.has(path) && !this._pending.has(path) && !this._queue.includes(path)) {
        this._queue.push(path);
      }
    }
    if (this._active || this._queue.length === 0) return;
    this._active = true;
    const run = this._run;
    setTimeout(() => this._processQueue(run), this.START_DELAY);
  },

  /** Get cached blob URL for a path, or null if not yet cached. */
  get(path) {
    return this._blobs.get(path) || null;
  },

  /** Flush all cached blobs and abort pending fetches. Free memory. */
  flush() {
    // The old downloader is suspended at an await and wakes up after this returns. Without
    // the new run number it would find the NEXT folder's queue and work through it alongside
    // that folder's own downloader: one more parallel download per folder visited.
    this._run++;
    for (const [, controller] of this._pending) {
      controller.abort();
    }
    this._pending.clear();
    this._queue.length = 0;
    // Revoke blob URLs to free memory
    for (const [, blobUrl] of this._blobs) {
      URL.revokeObjectURL(blobUrl);
    }
    this._blobs.clear();
    this._bytes = 0;
    this._full = false;
    this._active = false;
    this._currentContext = null;
  },

  /** Process the queue one item at a time (HDD-friendly). */
  async _processQueue(run) {
    while (run === this._run && this._queue.length > 0) {
      const path = this._queue.shift();
      const controller = new AbortController();
      this._pending.set(path, controller);

      try {
        const url = `/api/stream/${encodeURIComponent(path)}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // Theater clips carry no size, so this is where an oversized one shows itself
        if (this._bytes + Number(res.headers.get("Content-Length") || 0) > this.MAX_BYTES) {
          controller.abort();
          if (run === this._run) { this._full = true; this._queue.length = 0; }
          break;
        }
        const blob = await res.blob();
        if (run !== this._run) break;
        this._blobs.set(path, URL.createObjectURL(blob));
        this._bytes += blob.size;
      } catch {
        // Skip failed and aborted fetches — workspace falls back to streaming
      } finally {
        if (this._pending.get(path) === controller) this._pending.delete(path);
      }
    }
    if (run === this._run) this._active = false;
  },
};

// ── State ────────────────────────────────────────────────────
const state = {
  folders: [],
  currentFolder: null,
  currentVideos: [],
  allVideos: [],
  theaterClips: [],
  playlists: [],
  streamingServices: [],         // launcher tiles: {id,name,url,accent,enabled,custom}
  currentView: "browse",
  currentSourceIndex: null,
  currentFolderKey: null,        // "<sourceIndex>:<folder>" for layout persistence
  currentFolderLayouts: {},      // videoPath -> { left, top, width, height, tileCols }
  searchQuery: "",
  theaterPlaying: false,
  workspaceOpen: false,
  workspaceClips: [],
  workspaceSource: null, // "theater" | "browse"
  workspaceFolderKey: null, // folder key for browse workspace layout persistence
  workspaceFullscreenToggling: false, // prevents fullscreenchange from closing workspace
  loadedPlaylistName: null, // tracks which playlist is loaded for auto-save
  siteName: "My Collection",
  theaterName: "My Theater",
  activeVideo: null, // clip currently open in the popup player (powers "loop this")
};

// ── DOM Refs ─────────────────────────────────────────────────
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const dom = {
  folderList: $("#folder-list"),
  videoGrid: $("#video-grid"),
  theaterGrid: $("#theater-grid"),
  theaterEmpty: $("#theater-empty"),
  playlistsList: $("#playlists-list"),
  playlistsEmpty: $("#playlists-empty"),
  streamingGrid: $("#streaming-grid"),
  streamingEmpty: $("#streaming-empty"),
  breadcrumb: $("#breadcrumb"),
  stats: $("#stats"),
  searchInput: $("#search-input"),
  modalOverlay: $("#modal-overlay"),
  playlistNameInput: $("#playlist-name-input"),
  toastContainer: $("#toast-container"),
  workspaceOverlay: $("#workspace-overlay"),
  workspaceCanvas: $("#workspace-canvas"),
};

// ── HTML escaping ────────────────────────────────────────────
// Clip titles come from whatever site a URL was downloaded from; names and paths come from
// disk. Everything interpolated into an innerHTML template goes through esc()
// (tests/test_frontend_behaviour.py checks every template).
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

// ── API Helpers ──────────────────────────────────────────────
const api = {
  async get(url) {
    const res = await fetch(url);
    return res.json();
  },
  async post(url, data) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    return res.json();
  },
  async del(url) {
    const res = await fetch(url, { method: "DELETE" });
    return res.json();
  },
  async delBody(url, data) {
    const res = await fetch(url, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    return res.json();
  },
};

// ── Toast Notifications ──────────────────────────────────────
// `action` ({label, href}) adds a real link the user can click — for a launch that can't
// open its own tab (a popup outside a user gesture is blocked). Callers pass a vetted
// https URL. Action toasts stay long enough to reach, and clicking the link dismisses it.
function toast(message, type = "info", action = null) {
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.textContent = message;
  let link = null;
  if (action) {
    link = document.createElement("a");
    link.className = "toast-action";
    link.href = action.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";   // same reverse-tabnabbing guard as the streaming tiles
    link.referrerPolicy = "no-referrer";
    link.textContent = action.label;
    el.classList.add("has-action");
    el.appendChild(link);
  }
  dom.toastContainer.appendChild(el);
  placeToasts();
  requestAnimationFrame(() => el.classList.add("show"));
  const dismiss = () => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 300);
  };
  const timer = setTimeout(dismiss, action ? 10000 : 2500);
  if (link) link.addEventListener("click", () => { clearTimeout(timer); dismiss(); });
}

// px kept between the toast stack, the orb/panel and the viewport edge. More than the 20px a
// toast slides in from (.toast translateX in styles.css), so it can't brush the orb mid-slide.
const TOAST_CLEARANCE = 24;

// The toasts' corner (bottom-right) is also the assistant orb's default spot, and the user
// can drag the orb anywhere. A toast with a link takes clicks, so one parked over the orb
// swallowed them — clicking the orb to close the chat opened the service instead. Keep the
// stack clear of the orb and the open chat panel: slide it left past them, or, with no
// room there (narrow window), above or below them. Removing a toast only shrinks the stack
// toward its anchored corner, so re-placing on add and whenever the orb or panel changes
// is enough.
function placeToasts() {
  const box = dom.toastContainer;
  box.style.right = box.style.bottom = "";                 // back to the CSS home
  if (!box.firstElementChild) return;
  const avoid = [$("#ai-orb"), $("#ai-panel")]              // orb first: it matters most
    .filter((el) => el && !el.classList.contains("hidden"))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width && r.height);
  if (!avoid.length) return;
  const home = box.getBoundingClientRect();
  const w = home.width, h = home.height, m = TOAST_CLEARANCE;
  const vw = window.innerWidth, vh = window.innerHeight;
  const blocker = (left, top, rects) => rects.find((r) =>
    left < r.right + m && left + w > r.left - m && top < r.bottom + m && top + h > r.top - m);

  // 1. Same height, slid left past whatever it would cover. Each step clears one obstacle
  //    for good (the stack only moves left), so this ends after at most avoid.length steps.
  let left = home.left;
  for (let r = blocker(left, home.top, avoid); r; r = blocker(left, home.top, avoid)) {
    left = r.left - m - w;
  }
  if (left === home.left) return;                           // nothing in the way
  if (left >= m) { box.style.right = `${vw - left - w}px`; return; }

  // 2. Same right edge, above or below an obstacle. If no spot clears them all, clear the
  //    first one alone (the orb, when shown) — a link over the orb is what this prevents.
  for (const rects of [avoid, avoid.slice(0, 1)]) {
    const top = rects.flatMap((r) => [r.top - m - h, r.bottom + m])
      .find((t) => t >= m && t + h <= vh - m && !blocker(home.left, t, rects));
    if (top != null) { box.style.bottom = `${vh - top - h}px`; return; }
  }
}

// assistant.js moves, shows and hides the orb and panel (drag, reset, restore, open/close) by
// their style and class; follow those changes so a toast already on screen moves out of the way.
const toastObstacleWatch = new MutationObserver(() => placeToasts());
["#ai-orb", "#ai-panel"].forEach((sel) => {
  const el = $(sel);
  if (el) toastObstacleWatch.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
});
window.addEventListener("resize", () => placeToasts());

// ── Navigation ───────────────────────────────────────────────
const viewScroll = {}; // per-view scroll memory (#main is the single scroll container)

// Breadcrumb + mobile folder chip always rendered together (single source of truth).
// Pass a folder path for "Library > folder", or null for the plain home crumb.
function renderBreadcrumb(folderPath) {
  const chipLabel = $("#mobile-folder-chip-label");
  if (!folderPath) {
    dom.breadcrumb.innerHTML = `<span class="crumb-home">Library</span>`;
    if (chipLabel) chipLabel.textContent = "Library";
    return;
  }
  dom.breadcrumb.innerHTML = `
    <span class="crumb-link" data-action="home">Library</span>
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
    <span class="crumb-current">${esc(folderPath)}</span>
  `;
  if (chipLabel) chipLabel.textContent = folderPath;
  $(".crumb-link")?.addEventListener("click", () => {
    switchView("browse");
    showFolderGrid();
  });
}

function switchView(view) {
  const main = $("#main");
  if (main && state.currentView) viewScroll[state.currentView] = main.scrollTop;
  const wasHidden = state.currentView !== view;
  state.currentView = view;
  $$(".view").forEach((v) => v.classList.remove("active"));
  $(`#view-${view}`).classList.add("active");
  // A width change can't re-clamp a grid in a hidden view (no tracks to clamp against), so its
  // spans still fit the old width. The theater re-renders on return (loadTheater); Browse with
  // a folder open does not. The grid observer (Bento grid) would catch it only after its
  // debounce — re-clamp now, before scroll is restored against the layout.
  if (wasHidden && view === "browse" && state.currentFolder) reclampBentoGrid(dom.videoGrid);
  $$(".nav-btn").forEach((b) => b.classList.remove("active"));
  $(`.nav-btn[data-view="${view}"]`)?.classList.add("active");
  $$("#mobile-tabbar .tab-btn").forEach((b) => b.classList.remove("active"));
  $(`#mobile-tabbar .tab-btn[data-view="${view}"]`)?.classList.add("active");
  if (main) main.scrollTop = viewScroll[view] || 0;

  // Keep the breadcrumb in sync with the active view — theater/playlists show the
  // plain home crumb instead of inheriting a stale "Library > folder" from browse.
  renderBreadcrumb(view === "browse" ? state.currentFolder : null);

  // Show/hide browse media controls
  const hasFolderVideos = view === "browse" && state.currentFolder;
  $("#browse-media-controls").style.display = hasFolderVideos ? "flex" : "none";

  if (view === "theater") loadTheater();
  if (view === "playlists") loadPlaylists();
  if (view === "streaming") loadStreaming();
  if (view === "browse" && !state.currentFolder) showFolderGrid();
}

$$(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view;
    if (view === "browse") {
      state.currentFolder = null;
      switchView("browse");
    } else {
      switchView(view);
    }
  });
});

// ── Sidebar Toggle ───────────────────────────────────────────
$("#btn-sidebar-toggle").addEventListener("click", () => {
  $("#sidebar").classList.toggle("collapsed");
});

// ── Browse Media Controls ────────────────────────────────────
// Pins a live preview on every card — N concurrent streams; user-invoked, matches pre-2.0 Play All behavior
$("#btn-play-all-browse").addEventListener("click", () => {
  $$("#video-grid .video-thumb").forEach((t) => {
    t.dataset.pinned = "1";
    const v = promoteThumb(t);
    if (v.readyState >= 1) v.currentTime = 2;
    v.play().catch(() => {});
  });
  toast("All previews playing", "info");
});

$("#btn-pause-all-browse").addEventListener("click", () => {
  $$("#video-grid .thumb-video").forEach((v) => v.pause());
  toast("All previews paused", "info");
});

$("#btn-unmute-all-browse").addEventListener("click", () => {
  $$("#video-grid .thumb-video").forEach((v) => { v.muted = false; });
  toast("All unmuted", "info");
});

$("#btn-mute-all-browse").addEventListener("click", () => {
  $$("#video-grid .thumb-video").forEach((v) => { v.muted = true; });
  toast("All muted", "info");
});

$("#btn-workspace-browse").addEventListener("click", () => {
  if (state.currentVideos.length === 0) {
    toast("No videos in this folder", "error");
    return;
  }
  const clips = state.currentVideos.map((v) => ({
    path: v.path,
    name: v.name,
    filename: v.filename,
    folder: v.folder,
    loopStart: null,
    loopEnd: null,
  }));
  openWorkspace(clips);
});

// ── Folder Sidebar ───────────────────────────────────────────
async function loadFolders() {
  state.folders = await api.get("/api/folders");
  let totalVideos = 0;
  dom.folderList.innerHTML = "";

  // Group folders by source
  const sourceGroups = new Map();
  state.folders.forEach((folder) => {
    totalVideos += folder.count;
    const src = folder.source || "Library";
    if (!sourceGroups.has(src)) sourceGroups.set(src, []);
    sourceGroups.get(src).push(folder);
  });

  const multiSource = sourceGroups.size > 1;

  sourceGroups.forEach((folders, sourceName) => {
    if (multiSource) {
      const header = document.createElement("div");
      header.className = "source-header";
      header.textContent = sourceName;
      dom.folderList.appendChild(header);
    }

    folders.forEach((folder) => {
      const el = document.createElement("button");
      el.className = "folder-item" + (folder.hidden ? " folder-hidden" : "");
      el.dataset.folder = folder.path;
      el.dataset.source = folder.sourceIndex;
      const eyeIcon = folder.hidden
        ? `<svg class="folder-eye" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`
        : `<svg class="folder-eye" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
      el.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <span class="folder-name">${esc(folder.name)}</span>
        <span class="folder-count">${folder.count}</span>
        <span class="folder-visibility-toggle" title="${folder.hidden ? "Show folder" : "Hide folder"}">${eyeIcon}</span>
      `;
      el.addEventListener("click", (e) => {
        if (e.target.closest(".folder-visibility-toggle")) {
          e.stopPropagation();
          toggleFolderVisibility(folder.sourceIndex, folder.name);
          return;
        }
        if (!folder.hidden) openFolder(folder.path, folder.sourceIndex);
      });
      dom.folderList.appendChild(el);
    });
  });

  const visibleFolders = state.folders.filter((f) => !f.hidden);
  const visibleVideos = visibleFolders.reduce((sum, f) => sum + f.count, 0);
  if (multiSource) {
    dom.stats.textContent = `${sourceGroups.size} sources · ${visibleFolders.length} folders · ${visibleVideos} videos`;
  } else {
    dom.stats.textContent = `${visibleFolders.length} folders · ${visibleVideos} videos`;
  }
}

async function toggleFolderVisibility(sourceIndex, folderName) {
  const key = `${sourceIndex}:${folderName}`;
  try {
    const result = await api.post("/api/folders/toggle-visibility", { key });
    toast(result.visible ? `"${folderName}" visible` : `"${folderName}" hidden`, "success");
    await loadFolders();
    showFolderGrid();
  } catch (err) {
    toast("Failed to toggle folder", "error");
  }
}

// ── Folder Grid (home view shows all folders as cards) ───────
function showFolderGrid() {
  state.currentFolder = null;
  state.currentSourceIndex = null;
  renderBreadcrumb(null);
  dom.videoGrid.innerHTML = "";

  // Hide browse media controls on folder grid
  $("#browse-media-controls").style.display = "none";

  $$(".folder-item").forEach((f) => f.classList.remove("active"));

  if (state.folders.length === 0) {
    dom.videoGrid.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" opacity="0.3"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <p>No media sources configured</p>
        <p class="hint">Click the <strong>gear icon</strong> in the sidebar to add a media folder</p>
      </div>`;
    return;
  }

  // Group by source for display
  const sourceGroups = new Map();
  state.folders.forEach((folder) => {
    const src = folder.source || "Library";
    if (!sourceGroups.has(src)) sourceGroups.set(src, []);
    sourceGroups.get(src).push(folder);
  });

  const multiSource = sourceGroups.size > 1;

  sourceGroups.forEach((folders, sourceName) => {
    if (multiSource) {
      const header = document.createElement("div");
      header.className = "source-grid-header";
      header.textContent = sourceName;
      dom.videoGrid.appendChild(header);
    }

    folders.forEach((folder) => {
      if (folder.hidden) return; // Don't show hidden folders in the grid
      const card = document.createElement("div");
      card.className = "folder-card";
      card.innerHTML = `
        <div class="folder-card-icon">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        </div>
        <div class="folder-card-info">
          <span class="folder-card-name">${esc(folder.name)}</span>
          <span class="folder-card-count">${folder.count} videos</span>
        </div>
      `;
      card.addEventListener("click", () => openFolder(folder.path, folder.sourceIndex));
      dom.videoGrid.appendChild(card);
    });
  });

  // "New Collection" card at the end
  const newCard = document.createElement("div");
  newCard.className = "folder-card new-collection-card";
  newCard.innerHTML = `
    <div class="folder-card-icon">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
      </svg>
    </div>
    <div class="folder-card-info">
      <span class="folder-card-name">New Collection</span>
      <span class="folder-card-count">Create a folder</span>
    </div>
  `;
  newCard.addEventListener("click", openNewCollectionModal);
  dom.videoGrid.appendChild(newCard);

  // New folder-grid content — start at the top, and drop any stale browse scroll memory
  const mainEl = $("#main");
  if (mainEl) { mainEl.scrollTop = 0; viewScroll.browse = 0; }
}

// ── Open Folder & Show Videos ────────────────────────────────
async function openFolder(folderPath, sourceIndex) {
  state.currentFolder = folderPath;
  state.currentSourceIndex = sourceIndex;
  const url = sourceIndex !== undefined
    ? `/api/videos/${encodeURIComponent(folderPath)}?source=${sourceIndex}`
    : `/api/videos/${encodeURIComponent(folderPath)}`;
  state.currentVideos = await api.get(url);

  // Update sidebar active state
  $$(".folder-item").forEach((f) => {
    f.classList.toggle("active", f.dataset.folder === folderPath && f.dataset.source == sourceIndex);
  });

  // Show browse media controls
  $("#browse-media-controls").style.display = "flex";

  // Show download/import buttons when inside a folder
  $("#btn-download-url-folder").style.display = "";
  $("#btn-import-video").style.display = "";

  // Breadcrumb
  renderBreadcrumb(folderPath);

  // Ensure browse view is active
  if (state.currentView !== "browse") switchView("browse");
  $("#view-browse").classList.add("active");

  // Tile sizes live per-folder alongside popup geometry — load before rendering
  const folderKey = sourceIndex != null ? `${sourceIndex}:${folderPath}` : folderPath;
  state.currentFolderKey = folderKey;
  state.currentFolderLayouts = await getFolderLayouts(folderKey);

  renderVideoGrid(state.currentVideos);

  // Background-prefetch folder videos for instant workspace loading
  const folderPaths = state.currentVideos.map((v) => v.path);
  const folderBytes = state.currentVideos.reduce((sum, v) => sum + v.size, 0);
  if (folderPaths.length > 0) prefetchCache.warm(folderPaths, folderKey, folderBytes);

  // New folder content — start at the top, and drop any stale browse scroll memory
  const mainEl = $("#main");
  if (mainEl) { mainEl.scrollTop = 0; viewScroll.browse = 0; }
}

// ── Thumbnail hover previews ─────────────────────────────────
// Cards render as lazy <img> thumbnails; a streaming <video> is created
// only while hovered (or pinned by "Play All"), then torn down.
const HOVER_CAPABLE = window.matchMedia("(hover: hover)").matches;

function promoteThumb(thumbEl) {
  let v = thumbEl.querySelector(".thumb-video");
  if (v) return v;
  v = document.createElement("video");
  v.className = "thumb-video";
  v.muted = true;
  v.preload = "metadata";
  v.src = `/api/stream/${encodeURIComponent(thumbEl.dataset.path)}`;
  v.addEventListener("loadedmetadata", () => {
    v.currentTime = 2;
    v.play().catch(() => {});
  }, { once: true });
  thumbEl.prepend(v);
  return v;
}

function demoteThumb(thumbEl) {
  if (thumbEl.dataset.pinned === "1") return;
  const v = thumbEl.querySelector(".thumb-video");
  if (!v) return;
  v.pause();
  v.removeAttribute("src");
  v.load();
  v.remove();
}

// ── Bento grid ────────────────────────────────────────────────
// Cards keep their natural aspect (portrait tiles are tall) and span fine-grained
// grid rows; grid-auto-flow: dense back-fills the gaps, tetris-style.
const BENTO_ROW = 8; // px — must match grid-auto-rows in .video-grid.bento / .theater-grid

// Clamp aspect so one pathological file can't produce an absurd tile.
// 0.4 covers even extra-tall phone formats (9:19.5 ≈ 0.46); 2.6 covers ultrawide.
const clampAspect = (w, h) => Math.min(Math.max(w / h, 0.4), 2.6);

// Bento tile widths are whole column spans; height always follows the clip aspect.
// Theater: fixed 12-track grid, fine-grained spans. Browse: the grid's own track IS one card,
// so a card spans whole cards (1 = today's size, up to 3 wide).
const BENTO_DEFAULT_COLS = { theater: 6, browse: 1 };
const BENTO_COL_RANGE = { theater: [2, 12], browse: [1, 3] };

// The theater used to set grid-template-columns inline to 1/2/3/4 tracks by clip count.
// That made column WIDTH depend on clip count, so any change rescaled every tile. The grid
// is now a fixed 12 tracks and that density heuristic survives as the DEFAULT SPAN — 12 is
// divisible by 1/2/3/4, so these spans render identically to the old column counts.
// A clip with a stored bentoCols ignores this and keeps the user's chosen size.
function theaterDefaultCols(count) {
  if (count <= 1) return 12;   // was 1 column
  if (count <= 4) return 6;    // was 2 columns
  if (count <= 9) return 4;    // was 3 columns
  return 3;                    // was 4 columns
}

// Resizing snaps to WHOLE-TILE multiples of the current default span (1x, 2x, 3x... a normal
// tile). Any other width leaves a strip narrower than one tile beside the enlarged tile, and
// `grid-auto-flow: dense` can only place a tile where it actually FITS — so that strip stays
// empty forever. Multiples guarantee the leftover is an exact number of tiles, which is what
// lets the neighbours slide in and re-pack around a resized tile.
function theaterSpanSteps(base) {
  const steps = [];
  for (let n = base; n <= 12; n += base) steps.push(n);
  return steps.length ? steps : [12];
}

function snapTheaterSpan(cols, base) {
  const steps = theaterSpanSteps(base);
  return steps.reduce((best, s) => (Math.abs(s - cols) < Math.abs(best - cols) ? s : best), steps[0]);
}

// Resolved pixel track widths + column gap. Parsing the computed value (rather than
// dividing container width by a column count) is what makes auto-fill grids work.
function gridTracks(grid) {
  const cs = getComputedStyle(grid);
  // A grid with no layout box reports the computed value ("repeat(12, 1fr)"),
  // not resolved tracks — only px values are real.
  const tracks = cs.gridTemplateColumns.split(" ")
    .filter((t) => t.endsWith("px")).map(parseFloat).filter((n) => !isNaN(n));
  return { tracks, gap: parseFloat(cs.columnGap) || 16, rowGap: parseFloat(cs.rowGap) || 16 };
}

// Pixel width of a tile spanning `cols` tracks (gaps between them included).
// Null when the grid has no resolved tracks (e.g. hidden) — callers fall back to measuring.
function bentoTileWidth(grid, cols) {
  const { tracks, gap } = gridTracks(grid);
  return spanWidth(tracks, gap, cols);
}

function spanWidth(tracks, gap, cols) {
  if (!tracks.length) return null;
  const n = Math.max(1, Math.min(cols, tracks.length));
  let w = 0;
  for (let i = 0; i < n; i++) w += tracks[i] || 0;
  return w + (n - 1) * gap;
}

// Apply a stored column span, clamped to the view's range AND to the columns that
// actually exist (a narrow viewport can't fit a 6-wide tile). The user's stored
// choice is never modified — only what we render. `trackCount` is passed by callers
// that measured the grid already (reclampBentoGrid); otherwise it is read here.
function applyBentoCols(card, cols, view, fallback, trackCount) {
  const [min, max] = BENTO_COL_RANGE[view];
  const grid = card.parentElement;
  if (trackCount == null) trackCount = grid ? gridTracks(grid).tracks.length : max;
  const dflt = fallback || BENTO_DEFAULT_COLS[view];
  let wanted = Math.max(min, Math.min(max, cols || dflt));
  // Snap stored sizes too, so tiles saved before this rule (or under a different clip count)
  // heal to a packable width instead of stranding a strip nothing can fill.
  if (view === "theater") wanted = snapTheaterSpan(wanted, dflt);
  const applied = Math.max(1, Math.min(wanted, trackCount || max));
  card.style.gridColumnEnd = `span ${applied}`;
  return applied;
}

function bentoSpan(card, knownWidth) {
  const grid = card.parentElement;
  if (!grid) return;
  const gap = parseFloat(getComputedStyle(grid).rowGap) || 16;
  // During a resize drag the column span changes every frame, so clientWidth would be
  // stale unless we forced a reflow per mousemove. Callers that already know the tile
  // width (computed from the grid tracks) pass it in instead.
  const width = knownWidth != null ? knownWidth : (card.clientWidth || 240);
  setBentoRows(card, width, bentoChrome(card), gap);
}

// Height of everything below the media (info bar / loop controls): 0 while skipped → typical
// fallback, self-corrected by the contentvisibilityautostatechange re-span.
function bentoChrome(card) {
  let chromeH = 2; // borders
  for (const el of card.children) {
    if (el !== card.firstElementChild) chromeH += el.offsetHeight || 48;
  }
  return chromeH;
}

function setBentoRows(card, width, chromeH, gap) {
  // Arithmetic, not measurement: cards use content-visibility:auto, so skipped
  // (off-screen) cards measure as empty placeholders. The media height is pure
  // math — aspect box = clientWidth / ar (the card's own box is always laid out).
  const media = card.firstElementChild; // .video-thumb / .theater-video-wrap
  const ar = parseFloat(media?.style.aspectRatio) || 16 / 9;
  const mediaH = width / ar;
  card.style.gridRowEnd = `span ${Math.max(1, Math.ceil((mediaH + chromeH + gap) / (BENTO_ROW + gap)))}`;
}

// Row spans for tiles whose column spans are set. One caption height serves all: a grid's tiles
// share the same one-line caption, and reading each makes the browser lay out every tile,
// off-screen ones included. A tile that does differ is re-spanned from its own height when it
// scrolls into view (contentvisibilityautostatechange) or its media loads.
function layoutBentoRows(cards, widths, gap) {
  if (!cards.length) return;
  const chrome = bentoChrome(cards[0]);
  cards.forEach((card, i) => setBentoRows(card, widths[i], chrome, gap));
}

// Size a freshly rendered set of tiles ({ card, cols }), measuring the grid once.
function layoutBentoCards(grid, items, view, fallback) {
  const { tracks, gap, rowGap } = gridTracks(grid);
  const cards = items.map(({ card }) => card);
  const applied = items.map(({ card, cols }) => applyBentoCols(card, cols, view, fallback, tracks.length));
  // A hidden grid has no tracks to compute a width from: measure, like bentoSpan does
  const widths = cards.map((card, i) => spanWidth(tracks, gap, applied[i]) ?? (card.clientWidth || 240));
  layoutBentoRows(cards, widths, rowGap);
}

// Re-derive a tile's column span from the stored choice — the same inputs a render uses —
// clamped to `trackCount`. False when there is no stored choice to go on (unknown tile).
function reapplyBentoCols(el, trackCount) {
  if (el.classList.contains("theater-cell")) {
    const clip = state.theaterClips.find((c) => c.path === el.dataset.path);
    if (!clip) return false;
    applyBentoCols(el, clip.bentoCols, "theater", theaterDefaultCols(state.theaterClips.length), trackCount);
    return true;
  }
  if (el.dataset.path == null) return false;
  applyBentoCols(el, (state.currentFolderLayouts || {})[el.dataset.path]?.tileCols, "browse", undefined, trackCount);
  return true;
}

// Re-clamp every tile in a bento grid to the grid's current width: column spans from the
// stored choices, then row spans. applyBentoCols clamps to the tracks that exist at render
// time, so without this a narrower window keeps spans wider than the grid (and a wider one
// never gets the user's size back).
// The count to clamp against must come from the grid's TEMPLATE. The resolved
// gridTemplateColumns also lists implicit columns, and a span wider than the template is
// exactly what creates them — clamp against that and the oversized span keeps itself
// legal (a 3-wide card in a 2-column grid reads as 3 columns and stays 3 wide). So measure
// with every tile at one column, where no implicit column can exist, then apply.
// A hidden grid resolves no tracks, so there is nothing to clamp against: it is left as it
// was, and re-clamped when its view is shown again (switchView).
function reclampBentoGrid(grid) {
  if (!grid || !gridTracks(grid).tracks.length) return;
  bentoGridWidth.set(grid, grid.clientWidth);   // the observer's report of this width is not news
  const tiles = [...grid.children].filter((el) => el.matches(".video-card, .theater-cell"));
  const dragged = (el) => bentoResize && bentoResize.card === el;   // the drag owns its span
  const before = tiles.map((el) => el.style.gridColumnEnd);
  tiles.forEach((el) => { el.style.gridColumnEnd = "span 1"; });
  const { tracks, rowGap } = gridTracks(grid);
  tiles.forEach((el, i) => {
    if (dragged(el) || !reapplyBentoCols(el, tracks.length)) el.style.gridColumnEnd = before[i];
  });
  const settled = tiles.filter((el) => !dragged(el));
  layoutBentoRows(settled, settled.map((el) => el.clientWidth || 240), rowGap);
}

// Re-clamp whenever a grid's WIDTH changes, whatever changed it: the window, the sidebar
// (collapsing it fires no window resize, and init collapses it at tablet width), a view being
// shown. One ResizeObserver watches the two grid containers. Renders rebuild their children
// but never replace the containers, so observing them once keeps a rebuilt grid observed; the
// tiles themselves are never observed.
// Only a width change counts. A re-clamp's own output is new row spans, i.e. a new HEIGHT, so
// reacting to height would loop. It must also never change the width, which is why #main
// reserves its scrollbar gutter (styles.css): otherwise a re-clamp that makes the content
// overflow adds a scrollbar, the grid narrows, and the next re-clamp can remove it again.
// clientWidth on both sides (here and in reclampBentoGrid) so the two compare like for like;
// a re-clamp records the width it used, so switchView's immediate re-clamp isn't repeated
// when the observer then reports the grid being shown. Debounced: a sidebar transition
// reports a new width every frame.
const bentoGridWidth = new WeakMap();   // grid -> last width seen (0 while its view is hidden)
const bentoReclampDue = new Set();
let bentoResizeTimer;

function scheduleBentoReclamp(grids) {
  grids.forEach((g) => bentoReclampDue.add(g));
  clearTimeout(bentoResizeTimer);
  bentoResizeTimer = setTimeout(() => {
    const due = [...bentoReclampDue];
    bentoReclampDue.clear();
    // Checked when it runs: Browse's grid is only bento while a folder is open.
    due.filter((g) => g.matches(".video-grid.bento, .theater-grid")).forEach(reclampBentoGrid);
  }, 150);
}

if (typeof ResizeObserver === "function") {
  const bentoGridObserver = new ResizeObserver((entries) => {
    const resized = [];
    for (const { target } of entries) {
      const width = target.clientWidth;
      if (width === (bentoGridWidth.get(target) || 0)) continue;   // height only
      bentoGridWidth.set(target, width);
      if (width > 0) resized.push(target);                         // 0 = view hidden
    }
    if (resized.length) scheduleBentoReclamp(resized);
  });
  [dom.videoGrid, dom.theaterGrid].forEach((g) => bentoGridObserver.observe(g));
} else {
  // No ResizeObserver: a window resize is the only width change there is to see.
  window.addEventListener("resize", () => scheduleBentoReclamp([dom.videoGrid, dom.theaterGrid]));
}

// ── Render Video Grid ────────────────────────────────────────
function renderVideoGrid(videos) {
  // Tear down any live preview videos before rebuilding the grid,
  // otherwise detached <video> elements hold streams until GC
  dom.videoGrid.querySelectorAll(".thumb-video").forEach((v) => {
    v.pause();
    v.removeAttribute("src");
    v.load();
    v.remove();
  });
  dom.videoGrid.innerHTML = "";
  if (videos.length === 0) {
    dom.videoGrid.classList.remove("bento");
    dom.videoGrid.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" opacity="0.3"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <p>This folder is empty</p>
        <p class="hint">Download a video from a URL or import one from your computer</p>
      </div>`;
    return;
  }

  dom.videoGrid.classList.add("bento");
  const built = document.createDocumentFragment();
  const items = [];
  videos.forEach((video) => {
    const card = document.createElement("div");
    card.className = "video-card";
    card.dataset.path = video.path;   // lets a window resize re-read this card's stored tileCols
    card.innerHTML = `
      <div class="video-thumb" data-path="${esc(video.path)}">
        <img class="thumb-img" loading="lazy" decoding="async" alt=""
             src="/api/thumbnail/${encodeURIComponent(video.path)}" />
        <div class="thumb-overlay">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="white" opacity="0.9"><polygon points="5 3 19 12 5 21 5 3"/></svg>
        </div>
        <button class="add-theater-btn" data-tooltip="Add to ${esc(state.theaterName)}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <button class="delete-video-btn" data-tooltip="Delete video" data-path="${esc(video.path)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
        <button class="rename-video-btn" data-tooltip="Rename (in-app label)" data-path="${esc(video.path)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>
        </button>
      </div>
      <div class="video-info">
        <span class="video-name" title="${esc(video.filename)}">${esc(video.name)}</span>
        <span class="video-meta">${formatSize(video.size)}</span>
      </div>
    `;

    // Click thumbnail to play
    card.querySelector(".video-thumb").addEventListener("click", (e) => {
      if (e.target.closest(".add-theater-btn") || e.target.closest(".delete-video-btn") || e.target.closest(".rename-video-btn") || e.target.closest(".bento-resize-handle")) return;
      playVideo(video);
    });

    // Hover preview: promote to live video on enter, tear down on leave
    const thumbEl = card.querySelector(".video-thumb");
    const thumbImg = card.querySelector(".thumb-img");
    thumbImg.addEventListener("error", () => {
      thumbImg.remove();
      thumbEl.classList.add("thumb-fallback");
    }, { once: true });
    const applyThumbAspect = () => {
      if (thumbImg.naturalWidth <= 1) {
        thumbImg.remove();
        thumbEl.classList.add("thumb-fallback");
        return;
      }
      // Bento: adopt the clip's natural aspect (thumbnails preserve it), then re-span
      thumbEl.style.aspectRatio = `${clampAspect(thumbImg.naturalWidth, thumbImg.naturalHeight)}`;
      bentoSpan(card);
    };
    thumbImg.addEventListener("load", applyThumbAspect, { once: true });
    // Cached images may complete before the listener attaches — handle them now
    if (thumbImg.complete && thumbImg.naturalWidth > 0) applyThumbAspect();
    if (HOVER_CAPABLE) {
      thumbEl.addEventListener("mouseenter", () => promoteThumb(thumbEl));
      thumbEl.addEventListener("mouseleave", () => demoteThumb(thumbEl));
    }

    // Add to theater button
    card.querySelector(".add-theater-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      addToTheater(video);   // a rename updates this same object
    });

    // Delete video button
    card.querySelector(".delete-video-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      deleteVideo(video);
    });

    // Rename (in-app label) button — inline-edits the name; disk file untouched
    card.querySelector(".rename-video-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      startInlineRename(card.querySelector(".video-name"), video);
    });

    // Corner resize handle — same aspect-locked drag as the theater
    const cardResize = document.createElement("div");
    cardResize.className = "bento-resize-handle";
    cardResize.title = "Drag to resize";
    cardResize.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v6h-6"/><path d="M21 21l-7-7"/></svg>`;
    cardResize.addEventListener("mousedown", (e) => {
      startBentoResize(e, card, "browse", async (cols) => {
        // No local merge: saveFolderLayout merges into folderLayoutCache[folderKey], and
        // state.currentFolderLayouts IS that object, so the re-render sees tileCols too.
        // Capture the previous size FIRST — saveFolderLayout updates the cache optimistically.
        const prev = (state.currentFolderLayouts || {})[video.path]?.tileCols;
        const ok = await saveFolderLayout(state.currentFolderKey, video.path, { tileCols: cols });
        if (!ok) {
          // Save failed: the optimistic cache write already happened — put the old size
          // back and re-apply it to the tile so it doesn't sit wrong for the rest of the session.
          if (state.currentFolderLayouts) {
            state.currentFolderLayouts[video.path] =
              Object.assign(state.currentFolderLayouts[video.path] || {}, { tileCols: prev });
          }
          const revertedCols = applyBentoCols(card, prev, "browse");
          bentoSpan(card, bentoTileWidth(dom.videoGrid, revertedCols));
          toast("Couldn't save tile size", "error");
        }
      });
    });
    // Nest inside .video-thumb, NOT the card. bentoSpan's chromeH loop sums offsetHeight for
    // every direct child of the card except the first (the media box), and an absolutely
    // positioned element still reports its height — appending to the card would inflate every
    // tile's row span by ~20px. .video-thumb is the media box and is already position:relative.
    thumbEl.appendChild(cardResize);

    built.appendChild(card);
    items.push({ card, cols: (state.currentFolderLayouts || {})[video.path]?.tileCols });
    // Re-span the moment content-visibility renders the card for real (on scroll)
    card.addEventListener("contentvisibilityautostatechange", () => bentoSpan(card));
  });
  dom.videoGrid.appendChild(built);
  layoutBentoCards(dom.videoGrid, items, "browse"); // corrected as thumbnails load
}

// ── Inline Rename (in-app display label) ─────────────────────
// Turns a clip's name label into an editable field. Saving stores a display
// label keyed by the clip's PATH — the file on disk is never renamed. Enter or
// blur commits; Esc cancels; an empty value clears the label (reverts to filename).
// opts.host is an element that gets a `.renaming` class for the edit's duration
// (used by theater cells to keep their hover overlay visible while editing).
function startInlineRename(labelEl, clip, opts = {}) {
  if (!labelEl || labelEl.querySelector("input")) return; // already editing
  const original = clip.name;
  const host = opts.host || null;

  const input = document.createElement("input");
  input.type = "text";
  input.className = "rename-input";
  input.value = original;
  input.maxLength = 200;

  labelEl.textContent = "";
  labelEl.classList.add("editing");
  host && host.classList.add("renaming");
  labelEl.appendChild(input);
  input.focus();
  input.select();

  // Keep pointer/keyboard interaction inside the field from reaching the
  // card's play handler or the theater tile's drag-to-swap.
  ["mousedown", "click", "dblclick"].forEach((ev) =>
    input.addEventListener(ev, (e) => e.stopPropagation()));

  let done = false;
  const restore = (text) => {
    labelEl.classList.remove("editing");
    host && host.classList.remove("renaming");
    labelEl.textContent = text;
    labelEl.title = text;
  };

  const finish = async (commit) => {
    if (done) return;
    done = true;
    input.removeEventListener("blur", onBlur);
    if (!commit) { restore(original); return; }
    const value = input.value.trim();
    try {
      const res = await api.post("/api/clip-name", { path: clip.path, name: value });
      const newName = res.name || original;
      restore(newName);
      clip.name = newName;
      opts.onSaved && opts.onSaved(newName);
      toast(value ? `Renamed to "${newName}"` : "Name reset to filename", "info");
    } catch (err) {
      console.error("Rename error:", err);
      restore(original);
      toast("Rename failed", "error");
    }
  };

  const onBlur = () => finish(true);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", onBlur);
}

// ── Clip window sizing ───────────────────────────────────────
// Popup player and workspace panels: any size the user drags to, always the clip's shape.
const POPUP_MIN_W = 320;

// Width for a corner drag that keeps the clip's aspect. The pointer rarely moves along the
// diagonal, so whichever direction asks for the bigger change leads and the other follows.
function aspectDragWidth(startW, startVideoH, dx, dy, ar, minW) {
  const byX = startW + dx;
  const byY = (startVideoH + dy) * ar;
  return Math.max(minW, Math.round(Math.abs(byX - startW) >= Math.abs(byY - startW) ? byX : byY));
}

// Keep sending a drag's mouse events to the element it started on. Without this a mouseup that
// lands on a <video>'s built-in controls is swallowed by the browser and the drag never ends.
// `except`: things inside the element that stay clickable.
function captureDrag(el, except) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button === 0 && !(except && e.target.closest(except))) el.setPointerCapture(e.pointerId);
  });
}

// Popup size for a wanted width. `free` = the user made it this big: no upper limit (the
// overlay scrolls). Otherwise it is fitted to the screen, so a clip always opens fully visible.
function popupSize({ width, ar, chrome, viewW, viewH, free }) {
  let w = Math.max(width, POPUP_MIN_W);
  if (!free) w = Math.min(w, viewW * 0.95, Math.max(158, viewH * 0.92 - chrome) * ar);
  return { width: Math.round(w), height: Math.round(w / ar + chrome) };
}

// Popup and workspace panel share one saved geometry per clip. A popup enlarged past the screen
// (`free`) would bury every other panel, so it is scaled down to fit there.
function workspaceGeometry({ left, top, width, height, free }, viewW, viewH) {
  if (!free || (width <= viewW && height <= viewH)) return { left, top, width, height };
  const scale = Math.min(viewW / width, viewH / height) * 0.9;
  const w = Math.round(width * scale), h = Math.round(height * scale);
  return { left: Math.max(0, Math.min(left, viewW - w)), top: Math.max(0, Math.min(top, viewH - h)), width: w, height: h };
}

// ── Play Single Video (Draggable/Resizable Popup) ────────────
// Cache folder layouts in memory so we don't re-fetch every open
const folderLayoutCache = {};

async function getFolderLayouts(folderKey) {
  if (!folderKey) return {};
  if (folderLayoutCache[folderKey]) return folderLayoutCache[folderKey];
  try {
    const data = await api.get(`/api/folder-layouts/${encodeURIComponent(folderKey)}`);
    folderLayoutCache[folderKey] = data;
    return data;
  } catch { return {}; }
}

async function saveFolderLayout(folderKey, videoPath, layout) {
  if (!folderKey) return false;
  // Update cache
  if (!folderLayoutCache[folderKey]) folderLayoutCache[folderKey] = {};
  // Merge, mirroring the server: one entry holds BOTH the popup geometry and the bento tile
  // size, and the grid re-renders from this cache before any reload would refresh it.
  folderLayoutCache[folderKey][videoPath] =
    Object.assign(folderLayoutCache[folderKey][videoPath] || {}, layout);
  try {
    await api.post(`/api/folder-layouts/${encodeURIComponent(folderKey)}`, { videoPath, layout });
    return true;
  } catch (err) { console.error("Save folder layout error:", err); return false; }
}

async function playVideo(video) {
  state.activeVideo = { path: video.path, name: video.name };
  const folderKey = state.currentSourceIndex != null
    ? `${state.currentSourceIndex}:${state.currentFolder}`
    : state.currentFolder;

  // Get saved layout for this video in this folder
  const layouts = await getFolderLayouts(folderKey);
  const saved = layouts[video.path] || null;

  // Create overlay (click-through background)
  const overlay = document.createElement("div");
  overlay.className = "video-popup-overlay video-popup-draggable-overlay";

  // Create the popup panel
  const popup = document.createElement("div");
  popup.className = "video-popup video-popup-draggable";
  const popupLoopStartVal = video.loopStart != null ? formatTime(video.loopStart) : "";
  const popupLoopEndVal   = video.loopEnd   != null ? formatTime(video.loopEnd)   : "";

  popup.innerHTML = `
    <div class="video-popup-header">
      <span class="video-popup-title">${esc(video.folder)} / ${esc(video.name)}</span>
      <div class="video-popup-actions">
        <button class="cyber-btn accent" data-action="popup-add-theater" data-tooltip="Add to ${esc(state.theaterName)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          <span class="popup-btn-label">Add to ${esc(state.theaterName)}</span>
        </button>
        <button class="cyber-btn speed-btn" data-action="popup-smaller" data-tooltip="Smaller window" aria-label="Smaller window">−</button>
        <button class="cyber-btn speed-btn" data-action="popup-bigger" data-tooltip="Bigger window" aria-label="Bigger window">+</button>
        <button class="cyber-btn speed-btn" data-action="popup-speed"data-tooltip="Playback Speed">1x</button>
        <button class="cyber-btn speed-btn" data-action="popup-volume" data-tooltip="Volume Boost">100%</button>
        <button class="icon-btn" data-action="popup-close" data-tooltip="Close (Esc)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    </div>
    <div class="popup-loop-bar">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>
      <span class="popup-loop-label">Loop</span>
      <input type="text" class="loop-input" data-field="start" placeholder="0:00" value="${popupLoopStartVal}" data-tooltip="Loop start (m:ss)" />
      <span class="popup-loop-dash">→</span>
      <input type="text" class="loop-input" data-field="end" placeholder="0:00" value="${popupLoopEndVal}" data-tooltip="Loop end (m:ss)" />
      <button class="icon-btn-xs" data-action="popup-set-loop" data-tooltip="Apply Loop">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="icon-btn-xs" data-action="popup-clear-loop" data-tooltip="Clear Loop">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
    <video controls autoplay loop src="${esc(getVideoSrc(video))}"></video>
    <div class="popup-resize-handle" data-resize="se"></div>
  `;

  // Sizing is aspect-driven (snapPopupToAspect) — don't let CSS caps fight it
  popup.style.maxWidth = "none";
  popup.style.maxHeight = "none";

  // Apply saved layout or center defaults
  if (saved) {
    popup.style.left = `${saved.left}px`;
    popup.style.top = `${saved.top}px`;
    popup.style.width = `${saved.width}px`;
    popup.style.height = `${saved.height}px`;
  } else {
    popup.style.width = "80vw";
    popup.style.height = "75vh";
    popup.style.left = "50%";
    popup.style.top = "50%";
    popup.style.transform = "translate(-50%, -50%)";
  }

  overlay.appendChild(popup);

  // After appending, if centered with transform, convert to absolute coords
  if (!saved) {
    requestAnimationFrame(() => {
      const rect = popup.getBoundingClientRect();
      popup.style.left = `${rect.left}px`;
      popup.style.top = `${rect.top}px`;
      popup.style.transform = "none";
    });
  }

  // ── Drag from header ──
  let popupDrag = null;
  captureDrag(popup.querySelector(".video-popup-header"), "button");
  popup.querySelector(".video-popup-header").addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    e.preventDefault();
    popupDrag = {
      startX: e.clientX - popup.offsetLeft,
      startY: e.clientY - popup.offsetTop,
    };
  });

  // ── Resize from corner handle ──
  let popupResize = null;
  let popupDragEnded = false;
  captureDrag(popup.querySelector(".popup-resize-handle"));
  popup.querySelector(".popup-resize-handle").addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    popupResize = {
      startX: e.clientX,
      startY: e.clientY,
      startW: popup.offsetWidth,
      startH: popup.offsetHeight,
    };
  });

  function onMouseMove(e) {
    // Moving with no button held: the release never reached us, so end the drag here
    if ((popupDrag || popupResize) && !(e.buttons & 1)) { onMouseUp(); return; }
    if (popupDrag) {
      // The title bar stays reachable: never above the top, 50px always left on screen
      popup.style.left = `${Math.max(50 - popup.offsetWidth, e.clientX - popupDrag.startX)}px`;
      popup.style.top = `${Math.max(0, e.clientY - popupDrag.startY)}px`;
      popup.style.transform = "none";
    }
    if (popupResize) {
      const dx = e.clientX - popupResize.startX, dy = e.clientY - popupResize.startY;
      if (!dx && !dy) return;   // a plain click on the handle is not a resize
      popupFree = true;
      sizePopup(aspectDragWidth(popupResize.startW, popupResize.startH - popupChrome(),
        dx, dy, popupAspect(), POPUP_MIN_W));
    }
  }

  function onMouseUp() {
    if (popupDrag || popupResize) {
      popupDrag = null;
      popupResize = null;
      // The shape lock can leave the pointer over the backdrop; the click that always follows
      // mouseup (same task, so before this timeout) must not count as a click to close.
      popupDragEnded = true;
      setTimeout(() => { popupDragEnded = false; }, 0);
      savePopupLayout();   // on every drag/resize end
    }
  }

  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", onMouseUp);

  // Close on overlay click (outside popup)
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay && !popupDragEnded) closePopup();
  });

  popup.querySelector('[data-action="popup-close"]').addEventListener("click", closePopup);
  popup.querySelector('[data-action="popup-add-theater"]').addEventListener("click", () => {
    addToTheater(video);
  });
  popup.querySelector('[data-action="popup-speed"]').addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const vid = popup.querySelector("video");
    const speeds = [1, 1.5, 2];
    const idx = speeds.indexOf(vid.playbackRate);
    const next = speeds[(idx + 1) % speeds.length];
    vid.playbackRate = next;
    btn.textContent = next + "x";
  });

  // Volume boost via Web Audio API GainNode (100% → 150% → 200%)
  popup.querySelector('[data-action="popup-volume"]').addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const vid = popup.querySelector("video");
    if (!vid._gainNode) {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const source = ctx.createMediaElementSource(vid);
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      vid._gainNode = gain;
      vid._audioCtx = ctx;
    }
    const levels = [1.0, 1.5, 2.0];
    const labels = ["100%", "150%", "200%"];
    const idx = levels.indexOf(vid._gainNode.gain.value);
    const next = (idx + 1) % levels.length;
    vid._gainNode.gain.value = levels[next];
    btn.textContent = labels[next];
  });

  // Apply loop from clip if pre-set (loop is already in inputs from template)
  {
    const vid = popup.querySelector("video");
    if (video.loopStart != null && video.loopEnd != null) {
      setupVideoLoop(vid, video.loopStart, video.loopEnd);
    }
  }

  // ── Aspect-aware window: the popup keeps the video's shape so bars can't appear ──
  const popupVid = popup.querySelector("video");
  // Set once the user resizes, and saved: that window reopens at the size they gave it.
  // Small screens always open fitted, whatever size a desktop saved.
  let popupFree = !!saved?.free && window.innerWidth > 1024;
  const popupAspect = () =>
    popupVid.videoWidth && popupVid.videoHeight ? popupVid.videoWidth / popupVid.videoHeight : 16 / 9;
  const popupChrome = () => popup.querySelector(".video-popup-header").offsetHeight
                          + popup.querySelector(".popup-loop-bar").offsetHeight;

  function sizePopup(width) {
    const size = popupSize({
      width, ar: popupAspect(), chrome: popupChrome(),
      viewW: window.innerWidth, viewH: window.innerHeight, free: popupFree,
    });
    popup.style.width = `${size.width}px`;
    popup.style.height = `${size.height}px`;
    return size;
  }

  function savePopupLayout() {
    return saveFolderLayout(folderKey, video.path, {
      left: popup.offsetLeft,
      top: popup.offsetTop,
      width: popup.offsetWidth,
      height: popup.offsetHeight,
      free: popupFree,
    });
  }

  function snapPopupToAspect() {
    if (!popupVid.videoWidth || !popupVid.videoHeight) return;
    const rect = popup.getBoundingClientRect(); // pre-resize position (transform-safe)
    const { width, height } = sizePopup(rect.width);
    // Keep the (possibly reshaped) window on-screen, or its top-left corner if it is bigger
    popup.style.left = `${Math.max(0, Math.min(rect.left + overlay.scrollLeft, window.innerWidth - width))}px`;
    popup.style.top = `${Math.max(0, Math.min(rect.top + overlay.scrollTop, window.innerHeight - height))}px`;
    popup.style.transform = "none";
  }

  // −/+ keep working where the mouse runs out of screen; they scale around the window's centre
  function stepPopup(factor) {
    popupFree = true;
    const { offsetLeft: left, offsetTop: top, offsetWidth: oldW, offsetHeight: oldH } = popup;
    const { width, height } = sizePopup(oldW * factor);
    popup.style.left = `${Math.max(0, left - (width - oldW) / 2)}px`;
    popup.style.top = `${Math.max(0, top - (height - oldH) / 2)}px`;
    popup.style.transform = "none";
    savePopupLayout();
  }
  popup.querySelector('[data-action="popup-smaller"]').addEventListener("click", () => stepPopup(0.8));
  popup.querySelector('[data-action="popup-bigger"]').addEventListener("click", () => stepPopup(1.25));
  if (popupVid.readyState >= 1) snapPopupToAspect(); // metadata may already be in (cache)
  popupVid.addEventListener("loadedmetadata", snapPopupToAspect, { once: true });
  popupVid.addEventListener("loadeddata", snapPopupToAspect, { once: true }); // settle pass

  // Popup loop set (persists for theater clips)
  popup.querySelector('[data-action="popup-set-loop"]').addEventListener("click", async () => {
    const vid = popup.querySelector("video");
    const startSec = parseTime(popup.querySelector('.loop-input[data-field="start"]').value);
    const endSec   = parseTime(popup.querySelector('.loop-input[data-field="end"]').value);
    if (startSec === null || endSec === null || endSec <= startSec) {
      toast("Invalid loop times. Use m:ss (e.g. 1:20)", "error");
      return;
    }
    setupVideoLoop(vid, startSec, endSec);

    // Persist if it's a theater clip
    const tc = state.theaterClips.find((c) => c.path === video.path);
    if (tc) {
      tc.loopStart = startSec;
      tc.loopEnd   = endSec;
      await api.post("/api/theater/loop", { path: video.path, loopStart: startSec, loopEnd: endSec }).catch(() => {});
      if (state.loadedPlaylistName) {
        await api.post("/api/playlists", { name: state.loadedPlaylistName, clips: state.theaterClips }).catch(() => {});
      }
    }
    toast(`Loop set: ${formatTime(startSec)} → ${formatTime(endSec)}`, "success");
  });

  // Popup loop clear (persists for theater clips)
  popup.querySelector('[data-action="popup-clear-loop"]').addEventListener("click", async () => {
    const vid = popup.querySelector("video");
    if (vid._loopHandler) {
      vid.removeEventListener("timeupdate", vid._loopHandler);
      vid._loopHandler = null;
    }
    popup.querySelector('.loop-input[data-field="start"]').value = "";
    popup.querySelector('.loop-input[data-field="end"]').value   = "";

    // Persist clear for theater clips
    const tc = state.theaterClips.find((c) => c.path === video.path);
    if (tc) {
      tc.loopStart = null;
      tc.loopEnd   = null;
      await api.post("/api/theater/loop", { path: video.path, loopStart: null, loopEnd: null }).catch(() => {});
      if (state.loadedPlaylistName) {
        await api.post("/api/playlists", { name: state.loadedPlaylistName, clips: state.theaterClips }).catch(() => {});
      }
    }
    toast("Loop cleared", "info");
  });

  function onEsc(e) {
    if (e.key === "Escape" && !state.workspaceOpen) closePopup();
  }
  document.addEventListener("keydown", onEsc);

  function closePopup() {
    savePopupLayout();   // final position
    const vid = popup.querySelector("video");
    if (vid) { vid.pause(); vid.src = ""; }
    overlay.remove();
    state.activeVideo = null;
    document.removeEventListener("keydown", onEsc);
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
  }

  document.body.appendChild(overlay);
}

// ── Theater ──────────────────────────────────────────────────
async function addToTheater(video) {
  const clip = {
    path: video.path,
    name: video.name,
    filename: video.filename,
    folder: video.folder,
    loopStart: null,
    loopEnd: null,
  };
  const data = await api.post("/api/theater", clip);
  state.theaterClips = data.clips || [];
  toast(`Added "${video.name}" to ${state.theaterName}`, "success");
}

async function loadTheater() {
  const data = await api.get("/api/theater");
  state.theaterClips = data.clips || [];
  renderTheater();
}

// ── Theater tile drag-to-swap ───────────────────────────────
// Grab a tile's video area and drop it on another tile to trade places.
// Listeners are module-scoped (added once) so re-renders don't stack them.
let theaterDrag = null;          // { path, name, startX, startY, moved, cell, chip }
let theaterSuppressClick = false;

// Bento tile resize — aspect-locked, so only the column span is dragged.
let bentoResize = null;

function startBentoResize(e, card, view, onCommit) {
  e.preventDefault();
  e.stopPropagation();          // keep drag-to-swap and card click out of it
  const grid = card.parentElement;
  if (!grid) return;
  const { tracks, gap } = gridTracks(grid);
  const startCols = parseInt(String(card.style.gridColumnEnd).replace("span ", ""), 10)
    || BENTO_DEFAULT_COLS[view];
  bentoResize = {
    card, grid, view, onCommit,
    startX: e.clientX,
    startCols,
    cols: startCols,
    track: tracks[0] || 120,
    gap,
    trackCount: tracks.length,
  };
  document.body.classList.add("bento-resizing");
}

// Swap two sibling nodes in place (no rebuild) via a temporary marker.
function _swapDomNodes(a, b) {
  const marker = document.createComment("swap");
  a.replaceWith(marker);
  b.replaceWith(a);
  marker.replaceWith(b);
}

async function swapTheaterClips(pathA, pathB) {
  const clips = state.theaterClips;
  const i = clips.findIndex((c) => c.path === pathA);
  const j = clips.findIndex((c) => c.path === pathB);
  if (i < 0 || j < 0 || i === j) return;

  // FLIP animation — no renderTheater() rebuild, so videos never reload/flicker.
  const cells = [...dom.theaterGrid.querySelectorAll(".theater-cell")];
  const cellA = cells.find((c) => c.dataset.path === pathA);
  const cellB = cells.find((c) => c.dataset.path === pathB);
  const first = new Map(cells.map((c) => [c, c.getBoundingClientRect()]));   // First

  [clips[i], clips[j]] = [clips[j], clips[i]];                // reorder state
  if (cellA && cellB) _swapDomNodes(cellA, cellB);            // reorder DOM in place

  const last = new Map(cells.map((c) => [c, c.getBoundingClientRect()]));    // Last (one reflow)
  const moved = [];
  cells.forEach((c) => {                                       // Invert
    const f = first.get(c), l = last.get(c);
    const dx = f.left - l.left, dy = f.top - l.top;
    if (!dx && !dy) return;
    c.style.transition = "none";
    c.style.transform = `translate(${dx}px, ${dy}px)`;
    moved.push(c);
  });
  void dom.theaterGrid.offsetHeight;                          // commit the inverted start position
  moved.forEach((c) => {                                       // Play — glide to natural spots
    c.style.transition = "transform 0.22s ease";
    c.style.transform = "";
  });
  setTimeout(() => moved.forEach((c) => {                      // clear inline styles once settled
    c.style.transition = "";
    c.style.transform = "";
  }), 280);

  // Persist: reorder theater.json + auto-save the loaded playlist (mirrors remove/loop)
  const paths = clips.map((c) => c.path);
  await api.post("/api/theater/reorder", { paths }).catch(() => {});
  if (state.loadedPlaylistName) {
    await api.post("/api/playlists", { name: state.loadedPlaylistName, clips }).catch(() => {});
  }
}

// Remove a theater tile without rebuilding the grid: the tile fades out and the
// survivors glide into their new spots (FLIP). renderTheater() would re-create every
// <video>, forcing all clips to reload — the same rebuild we removed from drag-to-swap.
async function removeTheaterClip(clip, cell) {
  const idx = state.theaterClips.findIndex((c) => c.path === clip.path);
  if (idx === -1) return;

  // Drop it from state locally rather than adopting the response wholesale — the
  // in-memory clips carry labels/loops the user may have just set.
  state.theaterClips.splice(idx, 1);

  // Release the stream before detaching (mirrors the workspace panel remove)
  const vid = cell.querySelector("video");
  if (vid) { vid.pause(); vid.removeAttribute("src"); vid.load(); }

  const survivors = [...dom.theaterGrid.querySelectorAll(".theater-cell")].filter((c) => c !== cell);
  cell.classList.add("theater-removing");          // fade/scale out (transform ⇒ no reflow)
  await new Promise((r) => setTimeout(r, 160));

  const first = new Map(survivors.map((c) => [c, c.getBoundingClientRect()]));  // First
  cell.remove();                                                                // grid reflows
  const last = new Map(survivors.map((c) => [c, c.getBoundingClientRect()]));   // Last

  const moved = [];
  survivors.forEach((c) => {                                                    // Invert
    const f = first.get(c), l = last.get(c);
    const dx = f.left - l.left, dy = f.top - l.top;
    if (!dx && !dy) return;
    c.style.transition = "none";
    c.style.transform = `translate(${dx}px, ${dy}px)`;
    moved.push(c);
  });
  void dom.theaterGrid.offsetHeight;                          // commit the inverted start position
  moved.forEach((c) => {                                      // Play — glide to natural spots
    c.style.transition = "transform 0.22s ease";
    c.style.transform = "";
  });
  setTimeout(() => moved.forEach((c) => {                     // clear inline styles once settled
    c.style.transition = "";
    c.style.transform = "";
  }), 280);

  if (state.theaterClips.length === 0) renderTheater();       // last clip → show the empty state

  // Persist: remove server-side + auto-save the loaded playlist (mirrors swap/loop)
  try {
    await api.del(`/api/theater/${encodeURIComponent(clip.path)}`);
    if (state.loadedPlaylistName) {
      await api.post("/api/playlists", { name: state.loadedPlaylistName, clips: state.theaterClips });
    }
    toast(`Removed "${clip.name}"`, "info");
  } catch (err) {
    console.error("Remove clip error:", err);
    toast("Failed to remove clip", "error");
    loadTheater();                                            // resync from the server
  }
}

function _clearDropTargets() {
  document.querySelectorAll(".theater-cell.theater-drop-target")
    .forEach((c) => c.classList.remove("theater-drop-target"));
}

document.addEventListener("mousemove", (e) => {
  if (!theaterDrag) return;
  if (!theaterDrag.moved && Math.hypot(e.clientX - theaterDrag.startX, e.clientY - theaterDrag.startY) < 5) return;
  if (!theaterDrag.moved) {
    theaterDrag.moved = true;
    theaterDrag.cell.classList.add("theater-dragging");
    const v = theaterDrag.cell.querySelector(".theater-video"); // stop a hover-preview mid-grab
    if (v && v._hoverStarted) { v._hoverStarted = false; v.pause(); }
    const chip = document.createElement("div");
    chip.className = "theater-drag-chip";
    chip.textContent = theaterDrag.name;
    document.body.appendChild(chip);
    theaterDrag.chip = chip;
  }
  e.preventDefault();
  theaterDrag.chip.style.left = `${e.clientX + 14}px`;
  theaterDrag.chip.style.top = `${e.clientY + 14}px`;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const target = el && el.closest(".theater-cell");
  _clearDropTargets();
  if (target && target !== theaterDrag.cell) target.classList.add("theater-drop-target");
});

document.addEventListener("mouseup", (e) => {
  if (!theaterDrag) return;
  const drag = theaterDrag;
  theaterDrag = null;
  if (drag.chip) drag.chip.remove();
  _clearDropTargets();
  drag.cell.classList.remove("theater-dragging");
  if (!drag.moved) return;                        // was a click, not a drag
  theaterSuppressClick = true;                    // swallow the click that follows a drag
  setTimeout(() => { theaterSuppressClick = false; }, 250);
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const target = el && el.closest(".theater-cell");
  if (!target || target === drag.cell) return;    // dropped on nothing / itself
  swapTheaterClips(drag.path, target.dataset.path);
});

function renderTheater() {
  dom.theaterGrid.innerHTML = "";
  const hasClips = state.theaterClips.length > 0;
  dom.theaterEmpty.classList.toggle("hidden", hasClips);
  dom.theaterGrid.classList.toggle("hidden", !hasClips);

  if (!hasClips) return;

  // Density now expresses itself as a DEFAULT SPAN over the fixed 12-column grid, so column
  // width no longer depends on clip count and resizing one tile never resizes another.
  const defaultCols = theaterDefaultCols(state.theaterClips.length);

  const built = document.createDocumentFragment();
  const items = [];
  state.theaterClips.forEach((clip) => {
    const cell = document.createElement("div");
    cell.className = "theater-cell";
    cell.dataset.path = clip.path;

    const hasLoop = clip.loopStart !== null && clip.loopEnd !== null;
    const loopStartDisplay = hasLoop ? formatTime(clip.loopStart) : "";
    const loopEndDisplay = hasLoop ? formatTime(clip.loopEnd) : "";

    cell.innerHTML = `
      <div class="theater-video-wrap">
        <video class="theater-video" src="${esc(getVideoSrc(clip))}" preload="none" loop muted></video>
        <div class="theater-cell-overlay">
          <span class="theater-clip-name">${esc(clip.name)}</span>
          <span class="theater-clip-folder">${esc(clip.cached ? "Cached" : clip.url ? "External URL" : clip.folder)}</span>
        </div>
        <div class="theater-cell-controls">
          <button class="icon-btn-sm" data-action="fullscreen" data-tooltip="Expand">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
          <button class="icon-btn-sm" data-action="toggle-mute" data-tooltip="Toggle Sound">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
          </button>
          <button class="icon-btn-sm" data-action="rename" data-tooltip="Rename (in-app label)">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>
          </button>
          <button class="icon-btn-sm danger-btn" data-action="remove" data-tooltip="Remove from ${esc(state.theaterName)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>
      <div class="loop-controls">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>
        <input type="text" class="loop-input" data-field="start" placeholder="0:00" value="${loopStartDisplay}" data-tooltip="Loop start (m:ss)" />
        <span class="loop-dash">\u2192</span>
        <input type="text" class="loop-input" data-field="end" placeholder="0:00" value="${loopEndDisplay}" data-tooltip="Loop end (m:ss)" />
        <button class="icon-btn-xs" data-action="set-loop" data-tooltip="Apply Loop">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
        </button>
      </div>
    `;

    // URL badge for external clips
    if (clip.url) {
      const badge = document.createElement("div");
      badge.className = "url-clip-badge";
      badge.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;
      cell.querySelector(".theater-video-wrap").appendChild(badge);
    }

    // Cached badge for yt-dlp downloaded clips
    if (clip.cached) {
      const badge = document.createElement("div");
      badge.className = "cached-clip-badge";
      badge.title = "Cached from: " + (clip.sourceUrl || "external");
      badge.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
      cell.querySelector(".theater-video-wrap").appendChild(badge);
    }

    // Bind events
    const video = cell.querySelector(".theater-video");

    cell.querySelector('[data-action="fullscreen"]').addEventListener("click", () => {
      if (video.requestFullscreen) video.requestFullscreen();
    });

    cell.querySelector('[data-action="toggle-mute"]').addEventListener("click", (e) => {
      video.muted = !video.muted;
      e.currentTarget.classList.toggle("unmuted", !video.muted);
    });

    // Rename (in-app label) — inline-edits the tile name; disk file untouched
    cell.querySelector('[data-action="rename"]').addEventListener("click", (e) => {
      e.stopPropagation();
      startInlineRename(cell.querySelector(".theater-clip-name"), clip, {
        host: cell, // keeps the hover overlay visible while editing
        onSaved: (newName) => {
          const tc = state.theaterClips.find((c) => c.path === clip.path);
          if (tc) tc.name = newName; // future renders + workspace pick up the label
        },
      });
    });

    cell.querySelector('[data-action="remove"]').addEventListener("click", async (e) => {
      e.stopPropagation();
      await removeTheaterClip(clip, cell);
    });

    cell.querySelector('[data-action="set-loop"]').addEventListener("click", async () => {
      const startInput = cell.querySelector('.loop-input[data-field="start"]');
      const endInput = cell.querySelector('.loop-input[data-field="end"]');
      const startSec = parseTime(startInput.value);
      const endSec = parseTime(endInput.value);

      if (startSec === null || endSec === null || endSec <= startSec) {
        toast("Invalid loop times. Use format m:ss (e.g., 1:20)", "error");
        return;
      }

      await api.post("/api/theater/loop", {
        path: clip.path,
        loopStart: startSec,
        loopEnd: endSec,
      });

      clip.loopStart = startSec;
      clip.loopEnd = endSec;
      setupVideoLoop(video, startSec, endSec);
      toast(`Loop set: ${formatTime(startSec)} \u2192 ${formatTime(endSec)}`, "success");
    });

    // Setup existing loop
    if (hasLoop) {
      setupVideoLoop(video, clip.loopStart, clip.loopEnd);
    }

    // Click video area to open popup player (not control buttons)
    cell.querySelector(".theater-video-wrap").addEventListener("click", (e) => {
      if (theaterSuppressClick) { theaterSuppressClick = false; return; }  // just finished a drag
      if (e.target.closest(".theater-cell-controls") || e.target.closest(".icon-btn-sm")) return;
      playVideo({
        path: clip.path,
        name: clip.name,
        folder: clip.folder || "Theater",
        url: clip.url || null,
        cached: clip.cached || false,
        loopStart: clip.loopStart,
        loopEnd: clip.loopEnd,
      });
    });

    // Hover preview (muted), mirroring the browse grid: play from the loop start
    // when a loop is set, else from 2s. Only touches clips that were paused, so it
    // never fights Play All; reads clip.loop* live, so a just-changed loop applies.
    const wrap = cell.querySelector(".theater-video-wrap");
    wrap.addEventListener("mouseenter", () => {
      if (!video.paused) return;              // already playing (e.g. Play All) — leave it be
      if (clip.loopStart != null && clip.loopEnd != null) {
        if (video.currentTime < clip.loopStart || video.currentTime >= clip.loopEnd) {
          video.currentTime = clip.loopStart; // jump into the loop region
        }
      } else if (video.currentTime < 2) {
        video.currentTime = 2;                // skip black intro frames, like browse
      }
      video._hoverStarted = true;
      video.play().catch(() => {});
    });
    wrap.addEventListener("mouseleave", () => {
      if (!video._hoverStarted) return;       // playback wasn't started by hover
      video._hoverStarted = false;
      video.pause();
      video.currentTime = clip.loopStart != null ? clip.loopStart : 2;
    });

    // Drag-to-swap: mousedown on the video area starts a drag (5px threshold in the
    // module-scoped mousemove); controls/buttons are excluded so they still click.
    wrap.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest(".theater-cell-controls") || e.target.closest(".icon-btn-sm")) return;
      theaterDrag = { path: clip.path, name: clip.name, startX: e.clientX, startY: e.clientY, moved: false, cell };
    });

    // Bento: adopt the clip's natural aspect once metadata arrives, then re-span
    video.addEventListener("loadedmetadata", () => {
      if (video.videoWidth && video.videoHeight) {
        wrap.style.aspectRatio = `${clampAspect(video.videoWidth, video.videoHeight)}`;
        bentoSpan(cell);
      }
    }, { once: true });

    // Corner resize handle — aspect-locked width drag
    const resizeHandle = document.createElement("div");
    resizeHandle.className = "bento-resize-handle";
    resizeHandle.title = "Drag to resize";
    resizeHandle.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v6h-6"/><path d="M21 21l-7-7"/></svg>`;
    resizeHandle.addEventListener("mousedown", (e) => {
      startBentoResize(e, cell, "theater", async (cols) => {
        clip.bentoCols = cols;
        const tc = state.theaterClips.find((c) => c.path === clip.path);
        if (tc) tc.bentoCols = cols;
        try {
          await api.post("/api/theater/size", { path: clip.path, cols });
          if (state.loadedPlaylistName) {
            await api.post("/api/playlists", {
              name: state.loadedPlaylistName, clips: state.theaterClips,
            });
          }
        } catch (err) {
          console.error("Save tile size error:", err);
          toast("Couldn't save tile size", "error");
          loadTheater();                                      // resync from the server
        }
      });
    });
    // Mounted INSIDE the media wrap, not on the cell: bentoSpan sums offsetHeight over
    // the cell's direct children (skipping only the first, the media box) to reserve
    // chrome height — and an absolutely-positioned element still reports offsetHeight,
    // so a handle parented to the cell would add its 20px to EVERY tile's row span.
    // The wrap is that skipped first child and is already position:relative, so the
    // handle's right/bottom anchoring is unchanged.
    wrap.appendChild(resizeHandle);

    built.appendChild(cell);
    items.push({ card: cell, cols: clip.bentoCols });
    cell.addEventListener("contentvisibilityautostatechange", () => bentoSpan(cell));
  });
  dom.theaterGrid.appendChild(built);
  // A stored bentoCols wins; otherwise the count-based default. Corrected as metadata loads.
  layoutBentoCards(dom.theaterGrid, items, "theater", defaultCols);

  // Staggered loading: load videos one-by-one to reduce HDD seek contention
  const theaterVideos = dom.theaterGrid.querySelectorAll(".theater-video");
  let theaterIdx = 0;
  function loadNextTheaterVideo() {
    if (theaterIdx >= theaterVideos.length) return;
    const v = theaterVideos[theaterIdx];
    v.preload = "metadata";
    v.load();

    let advanced = false;
    function advance() {
      if (advanced) return;
      advanced = true;
      theaterIdx++;
      setTimeout(loadNextTheaterVideo, 100);
    }

    v.addEventListener("loadedmetadata", advance, { once: true });
    v.addEventListener("error", advance, { once: true });
    // Fallback: 5s per video
    setTimeout(advance, 5000);
  }
  if (theaterVideos.length > 0) loadNextTheaterVideo();

  // Background-prefetch local videos for instant workspace loading
  const localPaths = state.theaterClips
    .filter((c) => !c.url && !c.cached)
    .map((c) => c.path);
  if (localPaths.length > 0) prefetchCache.warm(localPaths, "theater");
}

function setupVideoLoop(videoEl, startSec, endSec) {
  videoEl.currentTime = startSec;
  // Remove old listener if any
  videoEl._loopHandler && videoEl.removeEventListener("timeupdate", videoEl._loopHandler);

  const handler = () => {
    if (videoEl.currentTime >= endSec || videoEl.currentTime < startSec - 0.5) {
      videoEl.currentTime = startSec;
    }
  };
  videoEl._loopHandler = handler;
  videoEl.addEventListener("timeupdate", handler);
}

// Theater controls
$("#btn-play-all").addEventListener("click", () => {
  $$(".theater-video").forEach((v) => v.play().catch(() => {}));
  state.theaterPlaying = true;
  toast("All clips playing", "info");
});

$("#btn-stop-all").addEventListener("click", () => {
  $$(".theater-video").forEach((v) => v.pause());
  state.theaterPlaying = false;
  toast("All clips paused", "info");
});

$("#btn-unmute-all-theater").addEventListener("click", () => {
  $$(".theater-video").forEach((v) => { v.muted = false; });
  $$(".theater-cell-controls [data-action='toggle-mute']").forEach((b) => b.classList.add("unmuted"));
  toast("All clips unmuted", "info");
});

$("#btn-mute-all-theater").addEventListener("click", () => {
  $$(".theater-video").forEach((v) => { v.muted = true; });
  $$(".theater-cell-controls [data-action='toggle-mute']").forEach((b) => b.classList.remove("unmuted"));
  toast("All clips muted", "info");
});

$("#btn-clear-theater").addEventListener("click", async () => {
  if (!confirm(`Clear all clips from ${state.theaterName}?`)) return;
  for (const clip of [...state.theaterClips]) {
    await api.del(`/api/theater/${encodeURIComponent(clip.path)}`);
  }
  state.theaterClips = [];
  state.loadedPlaylistName = null;
  renderTheater();
  toast(`${state.theaterName} cleared`, "info");
});

// ══════════════════════════════════════════════════════════════
// ── WORKSPACE MODE ───────────────────────────────────────────
// ══════════════════════════════════════════════════════════════

let dragState = null;
let resizeState = null;
let scrubState = null; // { video, track } — active scrubber drag
let topZ = 0; // monotonic "bring to front" counter — clicking a panel raises only it, preserving everyone else's stacking

async function openWorkspace(clips) {
  const workspaceClips = clips || state.theaterClips;
  if (workspaceClips.length === 0) {
    toast("No videos to display", "error");
    return;
  }
  state.workspaceClips = workspaceClips;
  state.workspaceSource = clips ? "browse" : "theater";
  state.workspaceOpen = true;
  dom.workspaceOverlay.classList.remove("hidden");
  dom.workspaceCanvas.innerHTML = "";
  document.body.style.overflow = "hidden";

  // If opening from browse, restore saved folder layouts onto clips
  if (state.workspaceSource === "browse" && state.currentFolder) {
    const folderKey = state.currentSourceIndex != null
      ? `${state.currentSourceIndex}:${state.currentFolder}`
      : state.currentFolder;
    state.workspaceFolderKey = folderKey;
    const layouts = await getFolderLayouts(folderKey);
    state.workspaceClips.forEach((clip) => {
      const saved = layouts[clip.path];
      if (saved) {
        const g = workspaceGeometry(saved, window.innerWidth, window.innerHeight);
        clip.wsLeft = g.left;
        clip.wsTop = g.top;
        clip.wsWidth = g.width;
        clip.wsHeight = g.height;
      }
    });
  } else {
    state.workspaceFolderKey = null;
  }

  // Enter browser fullscreen
  if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }

  buildWorkspacePanels();

  // Wait for fullscreen to settle, then restore layout and start videos
  setTimeout(() => {
    restoreWorkspaceLayout();

    const wsVideos = Array.from(document.querySelectorAll(".ws-video"));

    // Check if all videos are prefetched (blob URLs = already in memory)
    const allPrefetched = wsVideos.every((v) => v.src.startsWith("blob:"));

    if (allPrefetched) {
      // Fast path: all videos are in memory — play them all immediately
      wsVideos.forEach((v) => {
        v.preload = "auto";
        v.load();
        v.play().catch(() => {});
      });
    } else {
      // Staggered loading one-by-one to reduce HDD seek contention
      let wsLoadIdx = 0;
      function loadNextWsVideo() {
        if (wsLoadIdx >= wsVideos.length) return;
        const v = wsVideos[wsLoadIdx];
        v.preload = "auto";
        v.load();
        wsLoadIdx++;

        let advanced = false;
        function advance() {
          if (advanced) return;
          advanced = true;
          v.play().catch(() => {});
          setTimeout(loadNextWsVideo, 200);
        }

        v.addEventListener("canplay", advance, { once: true });
        v.addEventListener("error", advance, { once: true });
        // Fallback if canplay never fires
        setTimeout(advance, 5000);
      }
      if (wsVideos.length > 0) loadNextWsVideo();
    }
  }, 100);
}

function closeWorkspace() {
  state.workspaceOpen = false;
  dom.workspaceOverlay.classList.add("hidden");

  // Pause and release all video elements
  $$(".ws-video").forEach((v) => { v.pause(); v.src = ""; });

  // Free prefetch cache memory (blob URLs revoked)
  prefetchCache.flush();

  dom.workspaceCanvas.innerHTML = "";
  document.body.style.overflow = "";

  // Exit browser fullscreen
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

function buildWorkspacePanels() {
  topZ = 0; // reset the stack on every rebuild
  state.workspaceClips.forEach((clip, i) => {
    const panel = document.createElement("div");
    panel.className = "ws-panel";
    panel.dataset.index = i;
    panel.dataset.path = clip.path;
    panel.style.zIndex = String(++topZ); // initial stack follows build order; topZ ends at panel count

    const hasLoop = clip.loopStart !== null && clip.loopEnd !== null;
    const loopStartDisplay = hasLoop ? formatTime(clip.loopStart) : "";
    const loopEndDisplay   = hasLoop ? formatTime(clip.loopEnd)   : "";

    panel.innerHTML = `
      <div class="ws-panel-titlebar">
        <span class="ws-panel-name">${esc(clip.name)}</span>
        <div class="ws-panel-btns">
          <button class="ws-btn" data-action="ws-toggle-play" data-tooltip="Play/Pause">
            <svg class="icon-play" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            <svg class="icon-pause" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
          </button>
          <button class="ws-btn speed-btn" data-action="ws-speed" data-tooltip="Speed">1x</button>
          <button class="ws-btn speed-btn" data-action="ws-volume" data-tooltip="Volume Boost">100%</button>
          <button class="ws-btn" data-action="ws-toggle-mute" data-tooltip="Toggle Sound">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
          </button>
          <button class="ws-btn ws-btn-danger" data-action="ws-remove" data-tooltip="Remove clip">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>
      <video class="ws-video" src="${esc(prefetchCache.get(clip.path) || getVideoSrc(clip))}" loop muted preload="${prefetchCache.get(clip.path) ? 'auto' : 'none'}"></video>
      <div class="ws-scrubber-bar">
        <div class="ws-scrubber-track">
          <div class="ws-scrubber-fill"></div>
          <div class="ws-scrubber-loop-region"></div>
        </div>
        <div class="ws-scrubber-meta">
          <span class="ws-scrubber-time">0:00 / 0:00</span>
          <div class="ws-loop-row">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>
            <input type="text" class="ws-loop-input" data-field="start" placeholder="0:00" value="${loopStartDisplay}" />
            <span class="ws-loop-dash">→</span>
            <input type="text" class="ws-loop-input" data-field="end" placeholder="0:00" value="${loopEndDisplay}" />
            <button class="ws-loop-apply" data-action="ws-set-loop" data-tooltip="Apply Loop">✓</button>
            <button class="ws-loop-clear" data-action="ws-clear-loop" data-tooltip="Clear Loop">✗</button>
          </div>
        </div>
      </div>
      <div class="ws-panel-resize-handle ws-resize-tl" data-resize="tl"></div>
      <div class="ws-panel-resize-handle ws-resize-tr" data-resize="tr"></div>
      <div class="ws-panel-resize-handle ws-resize-bl" data-resize="bl"></div>
      <div class="ws-panel-resize-handle ws-resize-br" data-resize="br"></div>
    `;

    const video = panel.querySelector(".ws-video");

    // Setup loop
    if (video && hasLoop) {
      setupVideoLoop(video, clip.loopStart, clip.loopEnd);
      video.currentTime = clip.loopStart;
    }

    // ── Scrubber ──────────────────────────────────────────────
    const scrubTrack   = panel.querySelector(".ws-scrubber-track");
    const scrubFill    = panel.querySelector(".ws-scrubber-fill");
    const scrubTimeEl  = panel.querySelector(".ws-scrubber-time");
    const loopRegionEl = panel.querySelector(".ws-scrubber-loop-region");

    function updateScrubberLoop() {
      if (clip.loopStart !== null && clip.loopEnd !== null && video.duration) {
        const dur = video.duration;
        loopRegionEl.style.left  = `${(clip.loopStart / dur) * 100}%`;
        loopRegionEl.style.width = `${((clip.loopEnd - clip.loopStart) / dur) * 100}%`;
      } else {
        loopRegionEl.style.width = "0";
      }
    }

    video.addEventListener("timeupdate", () => {
      if (!video.duration) return;
      const pct = (video.currentTime / video.duration) * 100;
      scrubFill.style.width = `${pct}%`;
      scrubTimeEl.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
    });

    video.addEventListener("loadedmetadata", () => {
      scrubTimeEl.textContent = `0:00 / ${formatTime(video.duration)}`;
      updateScrubberLoop();
    });

    scrubTrack.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      scrubState = { video, track: scrubTrack };
      // Seek immediately on click
      const rect = scrubTrack.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      if (video.duration) video.currentTime = pct * video.duration;
    });

    // Loop set
    panel.querySelector('[data-action="ws-set-loop"]').addEventListener("click", async (e) => {
      e.stopPropagation();
      const startInput = panel.querySelector('.ws-loop-input[data-field="start"]');
      const endInput   = panel.querySelector('.ws-loop-input[data-field="end"]');
      const startSec   = parseTime(startInput.value);
      const endSec     = parseTime(endInput.value);

      if (startSec === null || endSec === null || endSec <= startSec) {
        toast("Invalid loop times. Use m:ss (e.g. 1:20)", "error");
        return;
      }

      clip.loopStart = startSec;
      clip.loopEnd   = endSec;
      setupVideoLoop(video, startSec, endSec);
      updateScrubberLoop();

      // Persist if this is a theater clip
      const isTheaterClip = state.theaterClips.some((c) => c.path === clip.path);
      if (isTheaterClip) {
        await api.post("/api/theater/loop", { path: clip.path, loopStart: startSec, loopEnd: endSec }).catch(() => {});
        const tc = state.theaterClips.find((c) => c.path === clip.path);
        if (tc) { tc.loopStart = startSec; tc.loopEnd = endSec; }
        if (state.loadedPlaylistName) {
          await api.post("/api/playlists", { name: state.loadedPlaylistName, clips: state.theaterClips }).catch(() => {});
        }
      }
      toast(`Loop set: ${formatTime(startSec)} → ${formatTime(endSec)}`, "success");
    });

    // Loop clear
    panel.querySelector('[data-action="ws-clear-loop"]').addEventListener("click", async (e) => {
      e.stopPropagation();
      clip.loopStart = null;
      clip.loopEnd   = null;
      if (video._loopHandler) {
        video.removeEventListener("timeupdate", video._loopHandler);
        video._loopHandler = null;
      }
      panel.querySelector('.ws-loop-input[data-field="start"]').value = "";
      panel.querySelector('.ws-loop-input[data-field="end"]').value   = "";
      loopRegionEl.style.width = "0";

      // Persist clear for theater clips
      const isTheaterClip = state.theaterClips.some((c) => c.path === clip.path);
      if (isTheaterClip) {
        await api.post("/api/theater/loop", { path: clip.path, loopStart: null, loopEnd: null }).catch(() => {});
        const tc = state.theaterClips.find((c) => c.path === clip.path);
        if (tc) { tc.loopStart = null; tc.loopEnd = null; }
        if (state.loadedPlaylistName) {
          await api.post("/api/playlists", { name: state.loadedPlaylistName, clips: state.theaterClips }).catch(() => {});
        }
      }
      toast("Loop cleared", "info");
    });

    // Prevent scrubber bar clicks from triggering panel drag
    panel.querySelector(".ws-scrubber-bar").addEventListener("mousedown", (e) => e.stopPropagation());

    // Any click anywhere on the panel brings it to front — raise ONLY this panel to a
    // new top value so every other panel keeps the stacking the user arranged.
    panel.addEventListener("mousedown", () => {
      panel.style.zIndex = String(++topZ);
    });

    // Drag from anywhere on the panel (except buttons, resize handle, video controls)
    panel.addEventListener("mousedown", (e) => {
      // Skip if clicking interactive elements inside panel
      if (e.target.closest(".ws-btn, .ws-panel-resize-handle, .ws-scrubber-bar, video")) return;
      e.preventDefault();
      clearTimeout(wsRelayoutTimer);   // manual arrangement wins over a pending auto re-layout

      dragState = {
        panel,
        startX: e.clientX - panel.offsetLeft,
        startY: e.clientY - panel.offsetTop,
      };
    });

    // Resize handles (all four corners)
    panel.querySelectorAll(".ws-panel-resize-handle").forEach((handle) => {
      captureDrag(handle);
      handle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        panel.style.zIndex = String(++topZ); // grabbing a corner also brings the panel forward
        clearTimeout(wsRelayoutTimer);   // manual arrangement wins over a pending auto re-layout

        resizeState = {
          panel,
          corner: handle.dataset.resize,
          startX: e.clientX,
          startY: e.clientY,
          startW: panel.offsetWidth,
          startH: panel.offsetHeight,
          startLeft: panel.offsetLeft,
          startTop: panel.offsetTop,
        };
      });
    });

    // Toggle mute
    panel.querySelector('[data-action="ws-toggle-mute"]').addEventListener("click", (e) => {
      video.muted = !video.muted;
      e.currentTarget.classList.toggle("unmuted", !video.muted);
    });

    // Toggle play/pause
    const playBtn = panel.querySelector('[data-action="ws-toggle-play"]');
    playBtn.classList.add("playing"); // starts playing by default
    playBtn.addEventListener("click", () => {
      if (video.paused) {
        video.play().catch(() => {});
        playBtn.classList.add("playing");
      } else {
        video.pause();
        playBtn.classList.remove("playing");
      }
    });

    // Playback speed toggle (1x → 1.5x → 2x → 1x)
    panel.querySelector('[data-action="ws-speed"]').addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const speeds = [1, 1.5, 2];
      const idx = speeds.indexOf(video.playbackRate);
      const next = speeds[(idx + 1) % speeds.length];
      video.playbackRate = next;
      btn.textContent = next + "x";
    });

    // Volume boost (100% → 150% → 200%)
    panel.querySelector('[data-action="ws-volume"]').addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const labels = ["100%", "150%", "200%"];

      // Web Audio GainNode path
      if (!video._gainNode) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const source = ctx.createMediaElementSource(video);
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(ctx.destination);
        video._gainNode = gain;
        video._audioCtx = ctx;
      }
      const gainLevels = [1.0, 1.5, 2.0];
      const idx = gainLevels.indexOf(video._gainNode.gain.value);
      const next = (idx + 1) % gainLevels.length;
      video._gainNode.gain.value = gainLevels[next];
      btn.textContent = labels[next];
    });

    // Remove clip
    panel.querySelector('[data-action="ws-remove"]').addEventListener("click", async () => {
      try {
        if (state.workspaceSource === "theater") {
          // Remove from theater server-side
          const data = await api.del(`/api/theater/${encodeURIComponent(clip.path)}`);
          state.theaterClips = data.clips || [];
          // Auto-save to loaded playlist
          if (state.loadedPlaylistName) {
            await api.post("/api/playlists", {
              name: state.loadedPlaylistName,
              clips: state.theaterClips,
            });
          }
          toast(`Removed "${clip.name}"`, "info");
        } else {
          toast(`Hidden "${clip.name}"`, "info");
        }
      } catch (err) {
        console.error("Remove clip error:", err);
        toast("Failed to remove clip", "error");
        return;
      }
      // Remove from workspace state and DOM
      const idx = state.workspaceClips.indexOf(clip);
      if (idx !== -1) state.workspaceClips.splice(idx, 1);
      video.pause();
      video.src = "";
      panel.remove();
    });

    dom.workspaceCanvas.appendChild(panel);
  });
}

// Pending re-layout after late video metadata arrives (see autoTileLayout). Cancelled the
// moment the user drags or resizes a panel, so it can never overwrite a manual arrangement.
let wsRelayoutTimer = null;
// Cancelling the pending timer isn't enough on its own: metadata for uncached clips keeps
// arriving for seconds, and each arrival would arm a fresh timer. Once a panel has actually
// been moved or resized, late metadata stops re-tiling until the next explicit auto-tile.
let wsUserArranged = false;

function autoTileLayout() {
  wsUserArranged = false;   // an auto-tile replaces any manual arrangement: re-arm the late re-layout
  // Array, not the raw NodeList — the layout below uses .map, which NodeList doesn't have
  const panels = [...$$(".ws-panel")];
  const count = panels.length;
  if (count === 0) return;

  const canvas = dom.workspaceCanvas;
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const gap = 8;
  const titlebarHeight = 32; // approximate height of .ws-panel-titlebar

  // Bento (justified rows). The old layout built a uniform cols x rows grid and shrank each
  // clip to fit INSIDE its slot, so a portrait clip in a landscape slot left dead margins on
  // both sides. Here every panel keeps its true aspect and each row is scaled so the row spans
  // the full canvas width — panels sit edge to edge with no wasted space. Panels stay
  // absolutely positioned, so they are still freely draggable, resizable and overlappable.
  // Uncached panels render with preload="none", so their metadata (and therefore their true
  // aspect) may not have arrived yet — those would silently fall back to 16:9 and a portrait
  // clip would get laid out landscape with black bars. Track them, nudge the metadata to load,
  // and re-run the layout once it does.
  const pending = [];
  const aspects = panels.map((p) => {
    const v = p.querySelector(".ws-video");
    if (v && v.videoWidth && v.videoHeight) return v.videoWidth / v.videoHeight;
    if (v) pending.push(v);
    return 16 / 9;
  });
  pending.forEach((v) => {
    if (v.preload === "none") v.preload = "metadata";
    v.addEventListener("loadedmetadata", () => {
      if (wsUserArranged) return;   // the user's arrangement wins over late metadata
      clearTimeout(wsRelayoutTimer);
      wsRelayoutTimer = setTimeout(() => {
        if (state.workspaceOpen && !wsUserArranged) autoTileLayout();
      }, 200);
    }, { once: true });
  });

  // Rows are built by TARGET HEIGHT, not by clip count: keep adding clips to a row until
  // justifying that row to the canvas width would make it shorter than the target, then close
  // it. Every row therefore lands at roughly the same height. (A count-based split cannot do
  // this — whichever row is designated "last" ends up absorbing every remaining clip, which
  // renders as a few normal panels on top and a strip of tiny ones underneath.)
  const buildRows = (targetH) => {
    const rows = [];
    let items = [], sum = 0;
    for (let i = 0; i < count; i++) {
      items.push(i);
      sum += aspects[i];
      const h = (cw - gap * (items.length + 1)) / sum;
      if (h <= targetH) { rows.push({ items, videoH: h }); items = []; sum = 0; }
    }
    if (items.length) {
      // An under-full final row would balloon if justified — cap it at the target height
      rows.push({ items, videoH: Math.min(targetH, (cw - gap * (items.length + 1)) / sum) });
    }
    return rows;
  };

  const stackHeight = (rows) =>
    rows.reduce((s, r) => s + r.videoH, 0) + titlebarHeight * rows.length + gap * (rows.length + 1);

  // A taller target closes rows sooner, so it yields more rows and a taller stack — meaning
  // stack height rises monotonically with the target. Binary search the tallest target that
  // still fits the canvas.
  let lo = 24, hi = ch;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (stackHeight(buildRows(mid)) > ch) hi = mid; else lo = mid;
  }
  const rows = buildRows(lo);

  // Safety net for extreme clip counts: if even the smallest rows overflow, scale the video
  // heights (aspects stay exact) rather than letting panels spill off the canvas.
  const naturalH = rows.reduce((s, r) => s + r.videoH, 0);
  const availH = ch - gap * (rows.length + 1) - titlebarHeight * rows.length;
  const scale = stackHeight(rows) > ch ? Math.max(0.05, availH / naturalH) : 1;
  rows.forEach((r) => { r.videoH *= scale; });

  let y = Math.max(gap, (ch - stackHeight(rows)) / 2 + gap);
  rows.forEach((row) => {
    const widths = row.items.map((i) => row.videoH * aspects[i]);
    const rowW = widths.reduce((a, b) => a + b, 0) + gap * (row.items.length - 1);
    let x = Math.max(gap, (cw - rowW) / 2);
    row.items.forEach((idx, k) => {
      const panel = panels[idx];
      panel.style.left = `${Math.round(x)}px`;
      panel.style.top = `${Math.round(y)}px`;
      panel.style.width = `${Math.round(widths[k])}px`;
      panel.style.height = `${Math.round(row.videoH + titlebarHeight)}px`;
      x += widths[k] + gap;
    });
    y += row.videoH + titlebarHeight + gap;
  });
}

function restoreWorkspaceLayout() {
  const panels = $$(".ws-panel");
  const hasLayout = state.workspaceClips.some((c) => c.wsWidth != null);

  if (!hasLayout) {
    autoTileLayout();
    return;
  }

  panels.forEach((panel, i) => {
    const clip = state.workspaceClips[i];
    if (clip && clip.wsWidth != null) {
      panel.style.left = `${clip.wsLeft}px`;
      panel.style.top = `${clip.wsTop}px`;
      panel.style.width = `${clip.wsWidth}px`;
      panel.style.height = `${clip.wsHeight}px`;
    }
    // Restore volume boost if saved
    if (clip && clip.wsVolume != null && clip.wsVolume !== 1.0) {
      const vid = panel.querySelector(".ws-video");
      if (vid) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const source = ctx.createMediaElementSource(vid);
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(ctx.destination);
        vid._gainNode = gain;
        vid._audioCtx = ctx;
        gain.value = clip.wsVolume;
        // Update per-panel volume button text
        const levels = [1.0, 1.5, 2.0];
        const labels = ["100%", "150%", "200%"];
        const idx = levels.indexOf(clip.wsVolume);
        const volBtn = panel.querySelector('[data-action="ws-volume"]');
        if (volBtn && idx !== -1) volBtn.textContent = labels[idx];
      }
    }
  });
}

function captureWorkspaceLayout() {
  const panels = $$(".ws-panel");
  panels.forEach((panel, i) => {
    if (state.workspaceClips[i]) {
      state.workspaceClips[i].wsLeft = panel.offsetLeft;
      state.workspaceClips[i].wsTop = panel.offsetTop;
      state.workspaceClips[i].wsWidth = panel.offsetWidth;
      state.workspaceClips[i].wsHeight = panel.offsetHeight;
      // Capture volume boost level
      const vid = panel.querySelector(".ws-video");
      state.workspaceClips[i].wsVolume = vid?._gainNode ? vid._gainNode.gain.value : 1.0;
    }
  });
}

async function saveWorkspaceLayout() {
  captureWorkspaceLayout();

  try {
    if (state.workspaceSource === "browse" && state.workspaceFolderKey) {
      // Save each clip's layout to folder_layouts.json
      for (const clip of state.workspaceClips) {
        if (clip.wsWidth != null) {
          await saveFolderLayout(state.workspaceFolderKey, clip.path, {
            left: clip.wsLeft,
            top: clip.wsTop,
            width: clip.wsWidth,
            height: clip.wsHeight,
            volume: clip.wsVolume,
            free: false,
          });
        }
      }
    } else if (state.workspaceSource === "theater") {
      const layouts = state.workspaceClips.map((c) => ({
        path: c.path,
        wsLeft: c.wsLeft,
        wsTop: c.wsTop,
        wsWidth: c.wsWidth,
        wsHeight: c.wsHeight,
        wsVolume: c.wsVolume,
      }));
      await api.post("/api/theater/layout", { layouts });
      // Also update local theater clips
      state.theaterClips.forEach((clip) => {
        const ws = state.workspaceClips.find((c) => c.path === clip.path);
        if (ws) {
          clip.wsLeft = ws.wsLeft;
          clip.wsTop = ws.wsTop;
          clip.wsWidth = ws.wsWidth;
          clip.wsHeight = ws.wsHeight;
          clip.wsVolume = ws.wsVolume;
        }
      });

      // Auto-save to loaded playlist if one is active
      if (state.loadedPlaylistName) {
        await api.post("/api/playlists", {
          name: state.loadedPlaylistName,
          clips: state.theaterClips,
        });
      }
    }
  } catch (err) {
    console.error("Save layout error:", err);
  }

  // Flash the save button green (always runs, even if API had an error)
  const btn = $("#ws-save-layout");
  btn.classList.add("ws-save-flash");
  setTimeout(() => {
    btn.classList.add("ws-save-fade");
    btn.classList.remove("ws-save-flash");
    setTimeout(() => btn.classList.remove("ws-save-fade"), 800);
  }, 600);

  const msg = state.loadedPlaylistName
    ? `Layout saved to "${state.loadedPlaylistName}"`
    : "Layout saved";
  toast(msg, "success");
}

// Global mouse handlers for drag & resize
document.addEventListener("mousemove", (e) => {
  if (scrubState) {
    const { video, track } = scrubState;
    const rect = track.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    if (video.duration) video.currentTime = pct * video.duration;
  }
  if (bentoResize) {
    const b = bentoResize;
    // Released outside the window: no mouseup ever reached us, so without this the drag
    // stays armed — the cursor keeps resizing the tile and the next unrelated click
    // commits whatever span it drifted to. CANCEL rather than commit: we never observed
    // the release, so the last span is not a size the user chose. Snap back to the span
    // that is actually persisted so the DOM can't disagree with the server.
    if (!(e.buttons & 1)) {
      if (b.cols !== b.startCols) {
        b.card.style.gridColumnEnd = `span ${b.startCols}`;
        bentoSpan(b.card, b.startCols * b.track + (b.startCols - 1) * b.gap);
      }
      bentoResize = null;
      document.body.classList.remove("bento-resizing");
      return;
    }
    const [min, max] = BENTO_COL_RANGE[b.view];
    const startW = b.startCols * b.track + (b.startCols - 1) * b.gap;
    const targetW = startW + (e.clientX - b.startX);
    const ceiling = Math.min(max, b.trackCount || max);
    let cols = Math.round((targetW + b.gap) / (b.track + b.gap));
    cols = Math.max(min, Math.min(ceiling, cols));
    // Theater: snap to whole-tile multiples so the leftover strip always fits a neighbour
    if (b.view === "theater") {
      cols = Math.min(ceiling, snapTheaterSpan(cols, theaterDefaultCols(state.theaterClips.length)));
    }
    if (cols !== b.cols) {
      b.cols = cols;
      b.card.style.gridColumnEnd = `span ${cols}`;
      // Pass the width we just chose — no forced reflow needed mid-drag
      bentoSpan(b.card, cols * b.track + (cols - 1) * b.gap);
    }
  }
  // Moving with no button held: the release never reached us, so end the drag here
  if ((dragState || resizeState) && !(e.buttons & 1)) dragState = resizeState = null;
  if (dragState) {
    wsUserArranged = true;   // set on real movement, so a click that only raises a panel doesn't count
    const { panel, startX, startY } = dragState;
    const canvas = dom.workspaceCanvas;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    const pw = panel.offsetWidth;
    const ph = panel.offsetHeight;
    const minVisible = 50; // Always keep 50px of panel visible

    let newX = e.clientX - startX;
    let newY = e.clientY - startY;

    // Clamp so panel can't go fully off-screen
    newX = Math.max(-(pw - minVisible), Math.min(cw - minVisible, newX));
    newY = Math.max(0, Math.min(ch - minVisible, newY)); // top clamped at 0 (never hide titlebar)

    panel.style.left = `${newX}px`;
    panel.style.top = `${newY}px`;
  }
  if (resizeState) {
    wsUserArranged = true;
    const { panel, corner, startX, startY, startW, startH, startLeft, startTop } = resizeState;
    // Left/top corners grow when the pointer moves left/up
    const west = corner.endsWith("l"), north = corner.startsWith("t");
    const dx = (e.clientX - startX) * (west ? -1 : 1);
    const dy = (e.clientY - startY) * (north ? -1 : 1);
    const vid = panel.querySelector(".ws-video");

    let newW, newH;
    if (!e.shiftKey && vid?.videoWidth && vid.videoHeight) {
      // Keep the clip's shape, so the picture fills the panel at any size, past the screen
      // included. Shift = free shape (the clip is letterboxed inside it).
      const ar = vid.videoWidth / vid.videoHeight;
      const chrome = panel.offsetHeight - vid.offsetHeight;
      newW = aspectDragWidth(startW, startH - chrome, dx, dy, ar, Math.max(200, Math.round(80 * ar)));
      newH = Math.round(newW / ar) + chrome;
    } else {
      newW = Math.max(200, startW + dx);
      newH = Math.max(150, startH + dy);
    }
    panel.style.width = `${newW}px`;
    panel.style.height = `${newH}px`;
    if (west) panel.style.left = `${startLeft + startW - newW}px`;
    if (north) panel.style.top = `${Math.max(0, startTop + startH - newH)}px`;   // titlebar stays reachable
  }
});

document.addEventListener("mouseup", () => {
  if (bentoResize) {
    const b = bentoResize;
    bentoResize = null;
    document.body.classList.remove("bento-resizing");
    // The handle sits inside the media wrap (so bentoSpan ignores it), which puts it
    // under that wrap's click-to-open-popup listener. A click always follows mouseup,
    // fired at the nearest common ancestor of the two targets — the wrap itself for any
    // drag starting and ending inside the tile — so a resize would also open the popup.
    // stopPropagation on the mousedown can't prevent that; swallow the one click that
    // follows instead. mouseup and click dispatch in the same task, so the timeout
    // always removes this listener after that click and never eats a later one.
    const swallowClick = (ev) => ev.stopPropagation();
    document.addEventListener("click", swallowClick, true);
    setTimeout(() => document.removeEventListener("click", swallowClick, true), 0);
    if (b.cols !== b.startCols) b.onCommit(b.cols);
  }
  dragState = null;
  resizeState = null;
  scrubState = null;
});

// Workspace toolbar buttons
$("#btn-workspace").addEventListener("click", () => openWorkspace());
$("#ws-exit").addEventListener("click", closeWorkspace);

$("#ws-play-all").addEventListener("click", () => {
  $$(".ws-video").forEach((v) => v.play().catch(() => {}));
});

$("#ws-pause-all").addEventListener("click", () => {
  $$(".ws-video").forEach((v) => v.pause());
});

$("#ws-unmute-all").addEventListener("click", () => {
  $$(".ws-video").forEach((v) => { v.muted = false; });
  $$('[data-action="ws-toggle-mute"]').forEach((b) => b.classList.add("unmuted"));
  toast("All unmuted", "info");
});

$("#ws-mute-all").addEventListener("click", () => {
  $$(".ws-video").forEach((v) => { v.muted = true; });
  $$('[data-action="ws-toggle-mute"]').forEach((b) => b.classList.remove("unmuted"));
  toast("All muted", "info");
});

$("#ws-volume-all").addEventListener("click", () => {
  const labels = ["100%", "150%", "200%"];
  const btn = $("#ws-volume-all");
  const currentLabel = btn.textContent.trim();
  const currentIdx = labels.indexOf(currentLabel);
  const nextIdx = (currentIdx + 1) % labels.length;

  const gainLevels = [1.0, 1.5, 2.0];
  const nextLevel = gainLevels[nextIdx];
  $$(".ws-video").forEach((vid) => {
    if (!vid._gainNode) {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const source = ctx.createMediaElementSource(vid);
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      vid._gainNode = gain;
      vid._audioCtx = ctx;
    }
    vid._gainNode.gain.value = nextLevel;
  });

  // Sync all per-panel volume buttons
  $$('[data-action="ws-volume"]').forEach((b) => {
    b.textContent = labels[nextIdx];
  });

  btn.textContent = labels[nextIdx];
  toast(`All volumes: ${labels[nextIdx]}`, "info");
});

$("#ws-save-layout").addEventListener("click", saveWorkspaceLayout);
$("#ws-tile").addEventListener("click", () => {
  autoTileLayout();
});

$("#ws-toggle-fullscreen").addEventListener("click", () => {
  state.workspaceFullscreenToggling = true;
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    document.documentElement.requestFullscreen().catch(() => {});
  }
  // Reset flag after fullscreen transition completes
  setTimeout(() => {
    state.workspaceFullscreenToggling = false;
  }, 300);
});

// ── Escape dispatcher ────────────────────────────────────────
// One listener closes only the topmost visible overlay (z-order),
// so stacked dialogs (e.g. folder picker over settings) unwind one
// layer per press instead of all closing at once. The video popup
// keeps its own per-instance handler (closure-scoped closePopup).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.workspaceOpen) { closeWorkspace(); return; }                // z 500
  const picker = $("#folder-picker-overlay");                           // z 450
  if (picker && !picker.classList.contains("hidden")) { closeFolderPicker(); return; }
  if (document.querySelector(".video-popup-overlay")) return;           // z 400 — popup's own handler closes it
  const escLayers = [
    ["#import-modal-overlay", closeImportModal],                        // z 110
    ["#settings-overlay", closeSettings],                               // z 100
    ["#modal-overlay", () => $("#modal-cancel").click()],               // z 100 (save playlist)
    ["#url-modal-overlay", () => $("#url-modal-cancel").click()],       // z 100
    ["#new-collection-overlay", closeNewCollectionModal],               // z 100
    ["#folder-dl-modal-overlay", () => $("#folder-dl-cancel").click()], // z 100
    ["#folder-sheet-overlay", closeFolderSheet],                        // z 95
  ];
  for (const [sel, close] of escLayers) {
    const el = $(sel);
    if (el && !el.classList.contains("hidden")) { close(); return; }
  }
});

// Sync workspace state if user exits fullscreen via browser chrome (F11, etc.)
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && state.workspaceOpen && !state.workspaceFullscreenToggling) {
    closeWorkspace();
  }
});

// ── Playlists ────────────────────────────────────────────────
$("#btn-save-playlist").addEventListener("click", () => {
  if (state.theaterClips.length === 0) {
    toast(`Add clips to ${state.theaterName} first`, "error");
    return;
  }
  dom.modalOverlay.classList.remove("hidden");
  dom.playlistNameInput.value = "";
  dom.playlistNameInput.focus();
});

$("#modal-cancel").addEventListener("click", () => {
  dom.modalOverlay.classList.add("hidden");
});

$("#modal-save").addEventListener("click", async () => {
  const name = dom.playlistNameInput.value.trim();
  if (!name) {
    toast("Enter a name", "error");
    return;
  }
  // Capture workspace layout if open, so playlist remembers panel positions
  if (state.workspaceOpen) captureWorkspaceLayout();
  await api.post("/api/playlists", { name, clips: state.theaterClips });
  state.loadedPlaylistName = name;
  dom.modalOverlay.classList.add("hidden");
  toast(`Playlist "${name}" saved`, "success");
});

dom.playlistNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("#modal-save").click();
  if (e.key === "Escape") $("#modal-cancel").click();
});

// ── Add URL Modal ────────────────────────────────────────────
$("#btn-add-url").addEventListener("click", () => {
  $("#url-modal-overlay").classList.remove("hidden");
  $("#url-input").value = "";
  $("#url-name-input").value = "";
  $("#url-input").focus();
});

$("#url-modal-cancel").addEventListener("click", () => {
  $("#url-modal-overlay").classList.add("hidden");
});

$("#url-modal-overlay").addEventListener("click", (e) => {
  if (e.target === $("#url-modal-overlay")) $("#url-modal-overlay").classList.add("hidden");
});

$("#url-modal-add").addEventListener("click", () => addUrlClip());

$("#url-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addUrlClip();
  if (e.key === "Escape") $("#url-modal-overlay").classList.add("hidden");
});

$("#url-name-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addUrlClip();
  if (e.key === "Escape") $("#url-modal-overlay").classList.add("hidden");
});

async function addUrlClip() {
  const url = $("#url-input").value.trim();
  if (!url) {
    toast("Paste a video URL", "error");
    return;
  }

  try { new URL(url); } catch {
    toast("Invalid URL", "error");
    return;
  }

  const rawName = $("#url-name-input").value.trim();

  // Always cache via yt-dlp (handles hotlink protection, DASH, referer, etc.)
  const addBtn = $("#url-modal-add");
  const progressArea = $("#url-download-progress");
  addBtn.disabled = true;
  addBtn.textContent = "Downloading...";
  if (progressArea) progressArea.classList.remove("hidden");

  try {
    const result = await api.post("/api/cache-external", { url, name: rawName });
    if (result.error) {
      toast(result.error, "error");
      return;
    }

    const clip = result.clip;
    const data = await api.post("/api/theater", clip);
    state.theaterClips = data.clips || [];
    $("#url-modal-overlay").classList.add("hidden");
    toast(`Cached "${clip.name}"`, "success");
    if (state.currentView === "theater") renderTheater();
  } catch (err) {
    const msg = err?.message || "Download failed";
    toast(msg, "error");
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = "Add";
    if (progressArea) progressArea.classList.add("hidden");
  }
}

async function loadPlaylists() {
  const data = await api.get("/api/playlists");
  state.playlists = data.playlists || [];
  renderPlaylists();
}

function renderPlaylists() {
  dom.playlistsList.innerHTML = "";
  const has = state.playlists.length > 0;
  dom.playlistsEmpty.classList.toggle("hidden", has);
  dom.playlistsList.classList.toggle("hidden", !has);

  if (!has) return;

  state.playlists.forEach((pl) => {
    const card = document.createElement("div");
    card.className = "playlist-card";
    card.innerHTML = `
      <div class="playlist-info">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
        <div>
          <span class="playlist-name">${esc(pl.name)}</span>
          <span class="playlist-count">${pl.clips.length} clips</span>
        </div>
      </div>
      <div class="playlist-actions">
        <button class="cyber-btn small" data-action="load" data-tooltip="Load into ${esc(state.theaterName)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
          Load
        </button>
        <button class="icon-btn-sm danger-btn" data-action="delete" data-tooltip="Delete Playlist">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
      </div>
    `;

    card.querySelector('[data-action="load"]').addEventListener("click", async () => {
      await api.post(`/api/playlists/${encodeURIComponent(pl.name)}/load`);
      state.loadedPlaylistName = pl.name;
      toast(`Loaded "${pl.name}"`, "success");
      switchView("theater");
    });

    card.querySelector('[data-action="delete"]').addEventListener("click", async () => {
      if (!confirm(`Delete playlist "${pl.name}"?`)) return;
      await api.del(`/api/playlists/${encodeURIComponent(pl.name)}`);
      toast(`Deleted "${pl.name}"`, "info");
      loadPlaylists();
    });

    dom.playlistsList.appendChild(card);
  });
}

// ── Search ───────────────────────────────────────────────────
let searchTimeout;
dom.searchInput.addEventListener("input", (e) => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => {
    state.searchQuery = e.target.value.trim().toLowerCase();
    if (state.searchQuery && state.currentFolder) {
      const filtered = state.currentVideos.filter(
        (v) => v.name.toLowerCase().includes(state.searchQuery) || v.filename.toLowerCase().includes(state.searchQuery)
      );
      renderVideoGrid(filtered);
    } else if (state.currentFolder) {
      renderVideoGrid(state.currentVideos);
    }
  }, 250);
});

// ── Mobile: tab bar, folder sheet, overflow menu, search ────
$$("#mobile-tabbar .tab-btn[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view;
    if (view === "browse") {
      state.currentFolder = null;
      switchView("browse");
    } else {
      switchView(view);
    }
  });
});

$("#tab-settings")?.addEventListener("click", openSettings);

function openFolderSheet() {
  const list = $("#folder-sheet-list");
  list.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.className = "folder-item";
  allBtn.innerHTML = `
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
    <span class="folder-name">All folders</span>`;
  allBtn.addEventListener("click", () => {
    closeFolderSheet();
    switchView("browse");
    showFolderGrid();
  });
  list.appendChild(allBtn);

  state.folders.filter((f) => !f.hidden).forEach((folder) => {
    const el = document.createElement("button");
    el.className = "folder-item";
    el.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
      <span class="folder-name">${esc(folder.name)}</span>
      <span class="folder-count">${folder.count}</span>`;
    el.addEventListener("click", () => {
      closeFolderSheet();
      switchView("browse");
      openFolder(folder.path, folder.sourceIndex);
    });
    list.appendChild(el);
  });

  $("#folder-sheet-overlay").classList.remove("hidden");
}

function closeFolderSheet() {
  $("#folder-sheet-overlay").classList.add("hidden");
}

$("#mobile-folder-chip")?.addEventListener("click", openFolderSheet);
$("#folder-sheet-overlay")?.addEventListener("click", (e) => {
  if (e.target === $("#folder-sheet-overlay")) closeFolderSheet();
});
// Overflow menu proxies clicks to the real (hidden) toolbar buttons
$("#btn-browse-overflow")?.addEventListener("click", (e) => {
  e.stopPropagation();
  $("#browse-overflow-menu").classList.toggle("hidden");
});
$$("#browse-overflow-menu [data-proxy]").forEach((item) => {
  item.addEventListener("click", () => {
    $("#browse-overflow-menu").classList.add("hidden");
    $(`#${item.dataset.proxy}`)?.click();
  });
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#browse-overflow-menu") && !e.target.closest("#btn-browse-overflow")) {
    $("#browse-overflow-menu")?.classList.add("hidden");
  }
});

// Collapsed search expands on tap (phone width only; CSS gates visuals)
$("#search-box").addEventListener("click", () => {
  if (window.matchMedia("(max-width: 640px)").matches && !$("#search-box").classList.contains("expanded")) {
    $("#search-box").classList.add("expanded");
    dom.searchInput.focus();
  }
});
dom.searchInput.addEventListener("blur", () => {
  if (!dom.searchInput.value) $("#search-box").classList.remove("expanded");
});

// ── Utility Functions ────────────────────────────────────────
function getVideoSrc(clip) {
  if (clip.url) return clip.url;
  return `/api/stream/${encodeURIComponent(clip.path)}`;
}



function formatSize(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatTime(seconds) {
  if (seconds === null || seconds === undefined) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function parseTime(str) {
  if (!str) return null;
  str = str.trim();
  const parts = str.split(":");
  if (parts.length === 1) {
    const n = parseFloat(parts[0]);
    return isNaN(n) ? null : n;
  }
  if (parts.length === 2) {
    const m = parseInt(parts[0]);
    const s = parseInt(parts[1]);
    return isNaN(m) || isNaN(s) ? null : m * 60 + s;
  }
  if (parts.length === 3) {
    const h = parseInt(parts[0]);
    const m = parseInt(parts[1]);
    const s = parseInt(parts[2]);
    return isNaN(h) || isNaN(m) || isNaN(s) ? null : h * 3600 + m * 60 + s;
  }
  return null;
}

// ── Tooltips ─────────────────────────────────────────────────
document.addEventListener("mouseover", (e) => {
  const target = e.target.closest("[data-tooltip]");
  if (!target) return;

  document.querySelectorAll(".tooltip-popup").forEach((t) => t.remove());

  const tip = document.createElement("div");
  tip.className = "tooltip-popup";
  tip.textContent = target.dataset.tooltip;
  document.body.appendChild(tip);

  const rect = target.getBoundingClientRect();
  tip.style.left = `${rect.left + rect.width / 2 - tip.offsetWidth / 2}px`;
  tip.style.top = `${rect.top - tip.offsetHeight - 8}px`;

  const tipRect = tip.getBoundingClientRect();
  if (tipRect.left < 4) tip.style.left = "4px";
  if (tipRect.right > window.innerWidth - 4) tip.style.left = `${window.innerWidth - tip.offsetWidth - 4}px`;
  if (tipRect.top < 4) {
    tip.style.top = `${rect.bottom + 8}px`;
  }

  requestAnimationFrame(() => tip.classList.add("show"));
});

document.addEventListener("mouseout", (e) => {
  const target = e.target.closest("[data-tooltip]");
  if (target) {
    document.querySelectorAll(".tooltip-popup").forEach((t) => t.remove());
  }
});

// ── Spacebar Play/Pause ─────────────────────────────────────
document.addEventListener("keydown", (e) => {
  // Don't trigger when typing in input fields
  if (e.target.matches("input, textarea")) return;

  if (e.code === "Space") {
    // Video popup modal - toggle play/pause
    const popup = document.querySelector(".video-popup-overlay");
    if (popup) {
      e.preventDefault();
      const video = popup.querySelector("video");
      if (video) video.paused ? video.play() : video.pause();
      return;
    }

    // Workspace mode - toggle all videos
    if (state.workspaceOpen) {
      e.preventDefault();
      const videos = $$(".ws-video");
      const anyPlaying = [...videos].some((v) => !v.paused);
      videos.forEach((v) => (anyPlaying ? v.pause() : v.play().catch(() => {})));
      return;
    }
  }
});

// ── Streaming (deep-link launcher tiles) ─────────────────────
// These OPEN a service in a new tab. Nothing is embedded: Netflix sends
// X-Frame-Options: DENY, Max sends frame-ancestors 'none', and even a frame that
// loaded would get no DRM licence — Widevine binds playback to the service's origin.

const LAUNCH_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;

/** Part of every icon URL. v2.8.2 and earlier served icons with a 7-day max-age under the
 *  bare /api/service-icon/<id>, so a browser that cached one there would keep showing it
 *  without asking the server; a URL those entries can't match is what retires them. The
 *  server now answers no-cache + ETag, so a new or re-fetched icon never needs this bumped —
 *  only another change to how icons are cached would. */
const ICON_URL_REV = "2";

/** Set by "Refresh Icons". Revalidation covers reloads, but within one page a re-render
 *  with an unchanged <img> URL can reuse the image already decoded for this document
 *  without asking the server, so a fresh query makes it fetch. Empty on a normal load. */
let iconBust = "";

function serviceIconUrl(id) {
  return `/api/service-icon/${encodeURIComponent(id)}?v=${ICON_URL_REV}${iconBust ? `&t=${iconBust}` : ""}`;
}

/** Defence in depth. The server already enforces https-only, but this value becomes
 *  an href in our own origin — a second gate costs nothing. */
function isSafeServiceUrl(url) {
  try { return new URL(url).protocol === "https:"; } catch { return false; }
}

function serviceHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return "#" + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** Give custom services a stable, distinct accent instead of eleven identical cyan tiles. */
function accentFromName(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return hslToHex(h, 68, 56);
}

async function loadStreaming() {
  const data = await api.get("/api/streaming");
  state.streamingServices = data.services || [];
  renderStreaming();
}

function renderStreaming() {
  if (!dom.streamingGrid) return;
  const shown = state.streamingServices.filter((s) => s.enabled && isSafeServiceUrl(s.url));
  dom.streamingGrid.innerHTML = "";
  dom.streamingEmpty.classList.toggle("hidden", shown.length > 0);
  dom.streamingGrid.classList.toggle("hidden", shown.length === 0);

  shown.forEach((svc) => {
    // A real <a>, not a div+onclick: middle-click, Ctrl-click and keyboard all work.
    // rel="noopener" is the security bit — without it the opened page receives
    // window.opener and can navigate this app elsewhere (reverse tabnabbing).
    const tile = document.createElement("a");
    tile.className = "streaming-tile";
    tile.href = svc.url;
    tile.target = "_blank";
    tile.rel = "noopener noreferrer";
    tile.referrerPolicy = "no-referrer";
    tile.style.setProperty("--svc-accent", svc.accent);
    tile.dataset.serviceId = svc.id;

    const launch = document.createElement("span");
    launch.className = "streaming-launch";
    launch.innerHTML = LAUNCH_ICON;   // constant markup, no user data

    // Fetched once server-side and cached in gitignored data/service_icons/.
    // A 404 means "no icon available" — drop the <img> and the tile falls back to
    // the text-only look, so a missing logo can never leave a broken-image box.
    const logo = document.createElement("img");
    logo.className = "streaming-logo";
    logo.alt = "";
    logo.decoding = "async";   // eager on purpose: every tile is above the fold and the
                               // icons are small local files, so lazy only risks blanks
    logo.src = serviceIconUrl(svc.id);
    logo.addEventListener("error", () => logo.remove());

    const name = document.createElement("div");
    name.className = "streaming-name";
    name.textContent = svc.name;      // user-controlled -> textContent, never innerHTML

    const host = document.createElement("div");
    host.className = "streaming-host";
    host.textContent = serviceHost(svc.url);

    tile.append(launch, logo, name, host);
    dom.streamingGrid.appendChild(tile);
  });
}

/** Used by the AI assistant ("open Netflix"). Matches on name, then host. Async: only the
 *  Streaming view and Settings fill state.streamingServices, so on a fresh page load the
 *  list is still empty and has to be fetched before the name can resolve. */
async function openStreamingService(query) {
  const q = String(query || "").trim().toLowerCase();
  // An empty name must match nothing — "".includes() is true for every service, which
  // would silently launch whichever one happens to be first in the list.
  if (!q) {
    toast("No streaming service was named", "error");
    return false;
  }
  if (!state.streamingServices.length) {
    try {
      const data = await api.get("/api/streaming");
      state.streamingServices = data.services || [];
    } catch { /* falls through to the no-match toast */ }
  }
  const list = state.streamingServices.filter((s) => isSafeServiceUrl(s.url));
  const svc = list.find((s) => s.name.toLowerCase() === q)
           || list.find((s) => s.id === q)
           || list.find((s) => s.name.toLowerCase().includes(q))
           || list.find((s) => serviceHost(s.url).includes(q));
  if (!svc) {
    toast(`No streaming service matching "${query}"`, "error");
    return false;
  }
  // Browsers only allow window.open within a few seconds of a click or key press, and this
  // runs after an LLM round trip. With "noopener" window.open returns null even when it
  // works, so its result can't reveal a block — ask the browser whether the gesture is still
  // live instead, and when it isn't, hand the user a real link rather than claim success.
  if (navigator.userActivation?.isActive) {
    window.open(svc.url, "_blank", "noopener,noreferrer");
    toast(`Opening ${svc.name}…`, "success");
    return true;
  }
  toast(`${svc.name} is ready`, "info", { label: `Open ${svc.name}`, href: svc.url });
  return true;
}

// ── Settings > Streaming ─────────────────────────────────────
async function loadStreamingSettings() {
  const data = await api.get("/api/streaming");
  state.streamingServices = data.services || [];
  renderStreamingSettings();
}

/** Single write path: the whole list is posted on every change, so the server sees
 *  one validated shape for add, edit, reorder and hide alike. */
async function persistStreaming(rerenderSettings = false) {
  const res = await api.post("/api/streaming", { services: state.streamingServices });
  if (res.error) {
    toast(res.error, "error");
    await loadStreamingSettings();   // the write was refused — resync to server truth
    return false;
  }
  state.streamingServices = res.services || [];
  if (rerenderSettings) renderStreamingSettings();
  renderStreaming();
  return true;
}

/** Look a row's service up by id at event time. Every successful persist swaps in fresh
 *  objects from the server response, so the `svc` a row was rendered from goes stale after
 *  the first save — editing it would change nothing that gets posted. */
function currentStreamingService(id) {
  return state.streamingServices.find((s) => s.id === id) || null;
}

function moveStreaming(id, delta) {
  const list = state.streamingServices;
  const from = list.findIndex((s) => s.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= list.length) return;
  [list[from], list[to]] = [list[to], list[from]];
  persistStreaming(true);
}

function renderStreamingSettings() {
  const list = $("#streaming-settings-list");
  if (!list) return;
  list.innerHTML = "";

  state.streamingServices.forEach((svc, i) => {
    const row = document.createElement("div");
    row.className = `streaming-setting${svc.enabled ? "" : " is-off"}`;
    row.style.setProperty("--svc-accent", svc.accent);

    const swatch = document.createElement("span");
    swatch.className = "streaming-swatch";

    const info = document.createElement("div");
    info.className = "streaming-setting-info";
    const label = document.createElement("span");
    label.className = "streaming-setting-name";
    label.textContent = svc.name;
    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.className = "streaming-setting-url";
    urlInput.value = svc.url;
    urlInput.spellcheck = false;
    urlInput.addEventListener("change", async () => {
      const cur = currentStreamingService(svc.id);
      if (!cur) return;
      const next = urlInput.value.trim();
      if (next === cur.url) return;
      if (!isSafeServiceUrl(next)) {
        toast("Only https:// links are allowed", "error");
        urlInput.value = cur.url;
        return;
      }
      cur.url = next;
      await persistStreaming();
    });
    info.append(label, urlInput);

    const move = document.createElement("div");
    move.className = "streaming-move";
    move.append(
      makeMoveBtn("M18 15l-6-6-6 6", i > 0, () => moveStreaming(svc.id, -1), "Move up"),
      makeMoveBtn("M6 9l6 6 6-6", i < state.streamingServices.length - 1, () => moveStreaming(svc.id, 1), "Move down"),
    );

    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = svc.enabled;
    toggle.title = "Show this tile";
    toggle.addEventListener("change", () => {
      const cur = currentStreamingService(svc.id);
      if (!cur) return;
      cur.enabled = toggle.checked;
      row.classList.toggle("is-off", !cur.enabled);
      persistStreaming();
    });

    row.append(swatch, info, move, toggle);

    // Built-ins are hidden via the checkbox, never deleted — a removed default would
    // just be re-appended by the server merge on the next read.
    if (svc.custom) {
      const del = document.createElement("button");
      del.className = "icon-btn-sm danger-btn";
      del.title = "Remove";
      del.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      del.addEventListener("click", async () => {
        state.streamingServices = state.streamingServices.filter((s) => s.id !== svc.id);
        if (await persistStreaming(true)) toast(`Removed "${svc.name}"`, "info");
      });
      row.appendChild(del);
    }

    list.appendChild(row);
  });
}

function makeMoveBtn(path, enabled, onClick, title) {
  const b = document.createElement("button");
  b.className = "icon-btn-sm";
  b.title = title;
  b.disabled = !enabled;
  b.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="${path}"/></svg>`;
  b.addEventListener("click", onClick);
  return b;
}

async function addStreamingService() {
  const nameEl = $("#streaming-name-input");
  const urlEl = $("#streaming-url-input");
  const name = nameEl.value.trim();
  const url = urlEl.value.trim();
  if (!name) { toast("Give the service a name", "error"); return; }
  if (!isSafeServiceUrl(url)) { toast("Enter a full https:// URL", "error"); return; }

  state.streamingServices.push({
    name, url, accent: accentFromName(name), enabled: true, custom: true,
  });
  if (await persistStreaming(true)) {
    nameEl.value = "";
    urlEl.value = "";
    toast(`Added "${name}"`, "success");
  }
}

/** Drop the fetched copies so each icon re-resolves, and re-render under a fresh icon URL
 *  (iconBust) so a file you just dropped into data/service_icons/ shows up immediately. */
async function refreshServiceIcons() {
  const btn = $("#btn-refresh-icons");
  btn.disabled = true;
  try {
    await Promise.all(state.streamingServices.map((s) =>
      api.del(`/api/service-icon/${encodeURIComponent(s.id)}`).catch(() => {})));
    iconBust = String(Date.now());
    renderStreaming();
    toast("Icons refreshed", "success");
  } finally {
    btn.disabled = false;
  }
}

$("#btn-refresh-icons").addEventListener("click", refreshServiceIcons);
$("#btn-add-streaming").addEventListener("click", addStreamingService);
$("#streaming-url-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addStreamingService();
});

// ── Settings ────────────────────────────────────────────────────
$("#btn-settings").addEventListener("click", openSettings);
$("#settings-close").addEventListener("click", closeSettings);
$("#btn-add-source").addEventListener("click", addNewSource);

$("#settings-overlay").addEventListener("click", (e) => {
  if (e.target === $("#settings-overlay")) closeSettings();
});

// Close settings on Escape
// Enter key in source path input triggers add
$("#source-path-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addNewSource();
});

function openSettings() {
  $("#settings-overlay").classList.remove("hidden");
  loadSourcesList();
  loadStreamingSettings();
}

function closeSettings() {
  $("#settings-overlay").classList.add("hidden");
}

async function loadSourcesList() {
  const data = await api.get("/api/sources");
  const list = $("#sources-list");
  list.innerHTML = "";

  if (data.sources.length === 0) {
    list.innerHTML = `<div class="source-empty">No sources configured yet. Add a folder below.</div>`;
    return;
  }

  data.sources.forEach((src) => {
    const item = document.createElement("div");
    item.className = "source-item";
    item.innerHTML = `
      <div class="source-info">
        <span class="source-name">${esc(src.name)}</span>
        <span class="source-path">${esc(src.path)}</span>
        ${!src.exists ? '<span class="source-missing">Path not found</span>' : `<span class="source-stats">${src.folders} folders, ${src.videos} videos</span>`}
      </div>
      <button class="icon-btn-sm danger-btn" data-action="remove-source" data-index="${src.index}" data-tooltip="Remove Source">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    `;
    item.querySelector('[data-action="remove-source"]').addEventListener("click", async (e) => {
      const index = e.currentTarget.dataset.index;
      if (!confirm(`Remove source "${src.name}"?\nThis only removes it from the app \u2014 no files are deleted.`)) return;
      await api.del(`/api/sources/${index}`);
      toast(`Removed "${src.name}"`, "info");
      loadSourcesList();
      await loadFolders();
      showFolderGrid();
    });

    list.appendChild(item);
  });
}

async function addNewSource() {
  const nameInput = $("#source-name-input");
  const pathInput = $("#source-path-input");
  const name = nameInput.value.trim();
  const path = pathInput.value.trim();

  if (!path) {
    toast("Enter a folder path", "error");
    pathInput.focus();
    return;
  }

  const result = await api.post("/api/sources", { name, path });
  if (result.error) {
    toast(result.error, "error");
    return;
  }
  toast(`Added "${name || path}"`, "success");
  nameInput.value = "";
  pathInput.value = "";
  loadSourcesList();
  await loadFolders();
  showFolderGrid();
}

// ── Folder Picker ───────────────────────────────────────────────
let folderPickerPath = "";

$("#btn-browse-folder").addEventListener("click", openFolderPicker);
$("#folder-picker-close").addEventListener("click", closeFolderPicker);
$("#folder-picker-cancel").addEventListener("click", closeFolderPicker);

$("#folder-picker-overlay").addEventListener("click", (e) => {
  if (e.target === $("#folder-picker-overlay")) closeFolderPicker();
});

$("#folder-picker-select").addEventListener("click", () => {
  if (folderPickerPath) {
    if (state._collectionPickerMode) {
      // Came from New Collection modal
      $("#collection-path-input").value = folderPickerPath;
      state._collectionPickerMode = false;
    } else {
      // Normal settings source picker
      $("#source-path-input").value = folderPickerPath;
    }
    closeFolderPicker();
  }
});

function openFolderPicker() {
  $("#folder-picker-overlay").classList.remove("hidden");
  folderPickerPath = "";
  browseTo("");
}

function closeFolderPicker() {
  $("#folder-picker-overlay").classList.add("hidden");
}

async function browseTo(path) {
  const url = path
    ? `/api/browse-folders?path=${encodeURIComponent(path)}`
    : "/api/browse-folders";

  const data = await api.get(url);
  if (data.error && !data.dirs) {
    toast(data.error, "error");
    return;
  }

  folderPickerPath = data.path || "";
  const pathDisplay = $("#folder-picker-path");
  pathDisplay.textContent = folderPickerPath || "Select a location...";

  const list = $("#folder-picker-list");
  list.innerHTML = "";

  // Parent directory button
  if (data.parent !== null && data.parent !== undefined) {
    const parentItem = document.createElement("div");
    parentItem.className = "folder-picker-item parent-dir";
    parentItem.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
      <span>.. (up one level)</span>
    `;
    parentItem.addEventListener("click", () => browseTo(data.parent));
    list.appendChild(parentItem);
  }

  if (data.dirs.length === 0 && data.parent !== null) {
    const empty = document.createElement("div");
    empty.className = "folder-picker-empty";
    empty.textContent = "No subfolders";
    list.appendChild(empty);
    return;
  }

  data.dirs.forEach((dir) => {
    const item = document.createElement("div");
    item.className = "folder-picker-item";
    item.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
      <span>${esc(dir.name)}</span>
    `;
    item.addEventListener("click", () => browseTo(dir.path));
    list.appendChild(item);
  });
}

// ── Shutdown Server ──────────────────────────────────────────
$("#btn-shutdown").addEventListener("click", async () => {
  if (!confirm("Stop the server? The page will become unresponsive.")) return;
  try {
    await api.post("/api/shutdown", {});
    document.body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;height:100vh;background:#0a0a0f;color:#55556a;font-family:Inter,sans-serif;flex-direction:column;gap:12px;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#ff3355" stroke-width="1.5"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>
        <p style="font-size:16px;">Server stopped. You can close this tab.</p>
      </div>`;
  } catch (e) {
    // Server already shutting down
  }
});

// ── Branding ─────────────────────────────────────────────────
async function loadBranding() {
  try {
    const data = await api.get("/api/branding");
    state.siteName = data.siteName || "My Collection";
    state.theaterName = data.theaterName || "My Theater";
  } catch (e) {
    // Defaults already set in state
  }
  applyBranding();
}

function applyBranding() {
  const { siteName, theaterName } = state;

  // Page title
  document.title = siteName;

  // Logo text
  const logoEl = $("#brand-site-name");
  if (logoEl) logoEl.textContent = siteName.toUpperCase();

  // Theater nav tooltip
  const navBtn = $("#nav-theater-btn");
  if (navBtn) navBtn.dataset.tooltip = theaterName;

  // Theater heading
  const headingEl = $("#brand-theater-heading");
  if (headingEl) headingEl.textContent = theaterName;

  // Theater empty state
  const emptyEl = $("#brand-theater-empty");
  if (emptyEl) emptyEl.textContent = `No clips in ${theaterName.toLowerCase()} yet`;

  // Playlists hint
  const hintEl = $("#brand-playlists-hint");
  if (hintEl) hintEl.textContent = `Add clips to ${theaterName} and save them as a playlist`;

  // Settings inputs (prefill current values)
  const siteInput = $("#branding-site-name");
  const theaterInput = $("#branding-theater-name");
  if (siteInput) siteInput.value = siteName;
  if (theaterInput) theaterInput.value = theaterName;
}

$("#btn-save-branding").addEventListener("click", async () => {
  const siteName = $("#branding-site-name").value.trim();
  const theaterName = $("#branding-theater-name").value.trim();
  const data = await api.post("/api/branding", { siteName, theaterName });
  state.siteName = data.siteName;
  state.theaterName = data.theaterName;
  applyBranding();
  toast("Names updated", "success");
});

// ══════════════════════════════════════════════════════════════
// ── COLLECTIONS: Create, Download, Import, Delete ────────────
// ══════════════════════════════════════════════════════════════

// ── New Collection Modal ────────────────────────────────────
let collectionPickerPath = "";

function openNewCollectionModal() {
  $("#new-collection-overlay").classList.remove("hidden");
  $("#collection-name-input").value = "";
  $("#collection-path-input").value = "";
  collectionPickerPath = "";
  $("#collection-name-input").focus();
}

function closeNewCollectionModal() {
  $("#new-collection-overlay").classList.add("hidden");
}

$("#collection-modal-cancel").addEventListener("click", closeNewCollectionModal);
$("#new-collection-overlay").addEventListener("click", (e) => {
  if (e.target === $("#new-collection-overlay")) closeNewCollectionModal();
});

// Browse button inside collection modal — reuse folder picker with a callback
$("#collection-browse-btn").addEventListener("click", () => {
  // Open the existing folder picker but set a flag so Select populates the collection path
  state._collectionPickerMode = true;
  openFolderPicker();
});

// Enter key in collection name
$("#collection-name-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") createCollection();
  if (e.key === "Escape") closeNewCollectionModal();
});

$("#collection-modal-create").addEventListener("click", createCollection);

async function createCollection() {
  const name = $("#collection-name-input").value.trim();
  const path = $("#collection-path-input").value.trim();

  if (!name) {
    toast("Enter a collection name", "error");
    $("#collection-name-input").focus();
    return;
  }
  if (!path) {
    toast("Choose a location first", "error");
    return;
  }

  try {
    const result = await api.post("/api/collections", { path, name });
    if (result.error) {
      toast(result.error, "error");
      return;
    }
    closeNewCollectionModal();
    toast(`Created "${name}"`, "success");
    await loadFolders();
    // Open the new collection
    openFolder(name, result.sourceIndex);
  } catch (err) {
    toast("Failed to create collection", "error");
  }
}

// ── Download URL to Folder ──────────────────────────────────
$("#btn-download-url-folder").addEventListener("click", () => {
  $("#folder-dl-modal-overlay").classList.remove("hidden");
  $("#folder-dl-url-input").value = "";
  $("#folder-dl-name-input").value = "";
  $("#folder-dl-url-input").focus();
});

$("#folder-dl-cancel").addEventListener("click", () => {
  $("#folder-dl-modal-overlay").classList.add("hidden");
});

$("#folder-dl-modal-overlay").addEventListener("click", (e) => {
  if (e.target === $("#folder-dl-modal-overlay")) {
    $("#folder-dl-modal-overlay").classList.add("hidden");
  }
});

$("#folder-dl-url-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") downloadToFolder();
  if (e.key === "Escape") $("#folder-dl-modal-overlay").classList.add("hidden");
});

$("#folder-dl-name-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") downloadToFolder();
  if (e.key === "Escape") $("#folder-dl-modal-overlay").classList.add("hidden");
});

$("#folder-dl-download").addEventListener("click", downloadToFolder);

async function downloadToFolder() {
  const url = $("#folder-dl-url-input").value.trim();
  if (!url) {
    toast("Paste a video URL", "error");
    return;
  }

  try { new URL(url); } catch {
    toast("Invalid URL", "error");
    return;
  }

  const name = $("#folder-dl-name-input").value.trim();
  const btn = $("#folder-dl-download");
  const progress = $("#folder-dl-progress");

  btn.disabled = true;
  btn.textContent = "Downloading...";
  progress.classList.remove("hidden");

  try {
    const result = await api.post("/api/folder-download", {
      url,
      folder: state.currentFolder,
      sourceIndex: state.currentSourceIndex,
      name: name || undefined,
    });

    if (result.error) {
      toast(result.error, "error");
      return;
    }

    $("#folder-dl-modal-overlay").classList.add("hidden");
    toast(`Downloaded "${result.name}"`, "success");
    // Refresh the current folder
    await openFolder(state.currentFolder, state.currentSourceIndex);
    await loadFolders(); // Update counts
  } catch (err) {
    toast("Download failed", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Download";
    progress.classList.add("hidden");
  }
}

// ── Import Videos ───────────────────────────────────────────
let importPickerPath = "";
let importSelectedFiles = [];

$("#btn-import-video").addEventListener("click", openImportModal);
$("#import-modal-close").addEventListener("click", closeImportModal);
$("#import-modal-cancel").addEventListener("click", closeImportModal);

$("#import-modal-overlay").addEventListener("click", (e) => {
  if (e.target === $("#import-modal-overlay")) closeImportModal();
});

$("#import-modal-import").addEventListener("click", importSelectedVideos);

function openImportModal() {
  $("#import-modal-overlay").classList.remove("hidden");
  importSelectedFiles = [];
  updateImportCount();
  importBrowseTo("");
}

function closeImportModal() {
  $("#import-modal-overlay").classList.add("hidden");
  importSelectedFiles = [];
}

function updateImportCount() {
  const count = importSelectedFiles.length;
  $("#import-selected-count").textContent = `${count} selected`;
  $("#import-modal-import").disabled = count === 0;
}

async function importBrowseTo(path) {
  const url = path
    ? `/api/browse-files?path=${encodeURIComponent(path)}`
    : "/api/browse-files";

  let data;
  try {
    data = await api.get(url);
  } catch {
    toast("Failed to browse", "error");
    return;
  }

  if (data.error && !data.dirs) {
    toast(data.error, "error");
    return;
  }

  importPickerPath = data.path || "";
  $("#import-picker-path").textContent = importPickerPath || "Select a location...";

  const list = $("#import-picker-list");
  list.innerHTML = "";

  // Parent directory
  if (data.parent !== null && data.parent !== undefined) {
    const parentItem = document.createElement("div");
    parentItem.className = "folder-picker-item parent-dir";
    parentItem.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
      <span>.. (up one level)</span>
    `;
    parentItem.addEventListener("click", () => importBrowseTo(data.parent));
    list.appendChild(parentItem);
  }

  // Directories
  if (data.dirs) {
    data.dirs.forEach((dir) => {
      const item = document.createElement("div");
      item.className = "folder-picker-item";
      item.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <span>${esc(dir.name)}</span>
      `;
      item.addEventListener("click", () => importBrowseTo(dir.path));
      list.appendChild(item);
    });
  }

  // Video files with checkboxes
  if (data.files && data.files.length > 0) {
    data.files.forEach((file) => {
      const item = document.createElement("div");
      item.className = "folder-picker-item import-file-item";
      const isChecked = importSelectedFiles.some((f) => f.path === file.path);
      item.innerHTML = `
        <input type="checkbox" class="import-checkbox" data-path="${esc(file.path)}" ${isChecked ? "checked" : ""} />
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span class="import-file-name">${esc(file.name)}</span>
        <span class="import-file-size">${formatSize(file.size)}</span>
      `;

      const checkbox = item.querySelector(".import-checkbox");
      item.addEventListener("click", (e) => {
        if (e.target !== checkbox) {
          checkbox.checked = !checkbox.checked;
        }
        if (checkbox.checked) {
          if (!importSelectedFiles.some((f) => f.path === file.path)) {
            importSelectedFiles.push(file);
          }
        } else {
          importSelectedFiles = importSelectedFiles.filter((f) => f.path !== file.path);
        }
        updateImportCount();
      });

      list.appendChild(item);
    });
  }

  // Empty state
  if ((!data.dirs || data.dirs.length === 0) && (!data.files || data.files.length === 0) && data.parent !== null) {
    const empty = document.createElement("div");
    empty.className = "folder-picker-empty";
    empty.textContent = "No folders or video files here";
    list.appendChild(empty);
  }
}

async function importSelectedVideos() {
  if (importSelectedFiles.length === 0) return;

  const btn = $("#import-modal-import");
  btn.disabled = true;
  btn.textContent = "Importing...";

  let successCount = 0;
  for (const file of importSelectedFiles) {
    try {
      const result = await api.post("/api/folder-import", {
        sourcePath: file.path,
        folder: state.currentFolder,
        sourceIndex: state.currentSourceIndex,
      });
      if (!result.error) successCount++;
    } catch {
      // Continue with next file
    }
  }

  btn.disabled = false;
  btn.textContent = "Import Selected";

  closeImportModal();
  toast(`Imported ${successCount} video${successCount !== 1 ? "s" : ""}`, "success");

  // Refresh current folder
  await openFolder(state.currentFolder, state.currentSourceIndex);
  await loadFolders();
}

// ── Delete Video ────────────────────────────────────────────
async function deleteVideo(video) {
  if (!confirm(`Delete "${video.name}"?\nThis permanently removes the file from disk.`)) return;

  try {
    const result = await api.delBody("/api/folder-video", { path: video.path });
    if (result.error) {
      toast(result.error, "error");
      return;
    }
    toast(`Deleted "${video.name}"`, "info");
    // Refresh
    await openFolder(state.currentFolder, state.currentSourceIndex);
    await loadFolders();
  } catch (err) {
    toast("Failed to delete video", "error");
  }
}

// ── Init ─────────────────────────────────────────────────────
async function init() {
  if (window.matchMedia("(min-width: 641px) and (max-width: 1024px)").matches) {
    $("#sidebar").classList.add("collapsed");
  }
  await loadBranding();
  await loadFolders();
  showFolderGrid();
}

init();
