# Video Collection - Quick Reference

## 30-Second Overview
- **What**: Portable web-based media center for browsing, playing, and managing personal video collections with workspace mode for multi-video layouts on 4K displays
- **Brand**: Customizable site name and theater name (set during install or in Settings)
- **Tech**: Python 3 + Flask + Waitress (backend), Vanilla JS SPA (frontend)
- **Status**: Production-ready
- **Port**: `http://localhost:7777`

## Key Design Principles
- Cyberpunk aesthetic: dark theme, cyan/purple accents, glass effects, subtle glow
- Apple-inspired UX: precision, minimalism, smooth interactions
- Zero external JS dependencies (no React, no jQuery, no build step)
- Portable: zip and move to any machine, run install script
- 2.0 design tokens: spacing `--space-1..6` (4/8/12/16/24/32px), control heights `--h-sm/md/lg` (28/34/40px), type scale 11/12/13/15/18px, glow only on hover/active/focus
- Responsive tiers: phone ≤640px (bottom tab bar, folder sheet, overflow menu; workspace hidden), tablet 641–1024px (collapsed sidebar rail), desktop >1024px

## File Structure
```
Video Collection/
├── server.py              ← Flask backend (all API routes, video streaming)
├── static/
│   ├── index.html         ← Single-page app shell (all views/modals)
│   ├── app.js             ← All frontend logic (~4000 lines)
│   ├── styles.css          ← All styles (~2750 lines)
│   └── favicon.svg        ← Play button icon (cyan-purple gradient)
├── data/
│   ├── config.json        ← Media source paths (user-configurable)
│   ├── theater.json       ← Current Theater clips + loop settings + layout
│   ├── playlists.json     ← Saved playlists (clips + layouts)
│   └── thumbnails/        ← Auto-generated video thumbnails (ffmpeg)
├── docs/
│   └── QUICK_REFERENCE.md ← THIS FILE
├── install.bat            ← Windows setup (auto-installs Python via winget)
├── install.sh             ← Linux/Mac setup (brew/apt)
├── start.bat              ← Windows launcher (cd /d for shell:startup compat)
├── start.sh               ← Linux/Mac launcher
├── desktop.py             ← pywebview native window launcher (optional)
├── start_desktop.bat      ← Windows launcher for desktop mode
├── requirements.txt       ← flask, waitress, pywebview, yt-dlp, google-genai (no flask-cors)
├── requirements-dev.txt   ← pytest (test suite only)
├── .gitignore             ← venv/, __pycache__/, data/thumbnails/
└── venv/                  ← Python virtual environment (never commit)
```

## Architecture & Data Flow

### Backend (server.py)
```
Config (data/config.json)
  └── siteName: "My Collection"               ← Customizable via install script or Settings UI
  └── theaterName: "My Theater"         ← Customizable via install script or Settings UI
  └── mediaPaths: [{path, name}, ...]     ← Multiple root folders supported
  └── excludedFolders: ["Scripts", ...]

API Routes:
  GET  /api/folders                      ← Folder tree across all sources
  GET  /api/videos/<folder>?source=N     ← Videos in folder (optional source disambiguation)
  GET  /api/stream/<path>                ← Video streaming with HTTP Range Requests (1MB chunks)
  GET  /api/thumbnail/<path>             ← ffmpeg-generated poster frames
  POST /api/clip-name                     ← Set/clear a clip's in-app display label {path, name} (disk file NOT renamed; empty name reverts to filename)
  GET  /api/branding                      ← Get custom site + theater names
  POST /api/branding                      ← Update custom names {siteName, theaterName}
  GET  /api/streaming                     ← Streaming launcher tiles (defaults merged with user list)
  POST /api/streaming                     ← Replace whole list {services:[...]} (add/edit/reorder/hide); clears fetched icons of re-pointed/removed services
  GET  /api/service-icon/<id>             ← Service icon; fetches+caches on first hit, enabled services only (404 = text-only tile); no-cache + strong ETag (304)
  DEL  /api/service-icon/<id>             ← Clear the FETCHED copy only (never the user's drop-in)
  GET  /api/sources                       ← List configured media roots
  POST /api/sources                      ← Add media root {name, path}
  DEL  /api/sources/<index>              ← Remove media root
  GET  /api/theater                      ← Current Theater clips
  POST /api/theater                      ← Add clip to Theater
  DEL  /api/theater/<path>               ← Remove clip
  POST /api/theater/layout               ← Save workspace panel positions
  POST /api/theater/reorder              ← Reorder clips to given path order (drag-swap)
  POST /api/theater/loop                 ← Set loop start/end on clip
  POST /api/theater/size                 ← Set a clip's bento column span {path, cols} (2-12; height follows aspect)
  GET  /api/playlists                    ← All saved playlists
  POST /api/playlists                    ← Save/update playlist (upsert by name)
  DEL  /api/playlists/<name>             ← Delete playlist
  POST /api/playlists/<name>/load        ← Load playlist into Theater
  GET  /api/health                       ← Health probe (sources online, timestamp)
  POST /api/shutdown                     ← Graceful server shutdown
  GET  /api/ai/config                    ← AI assistant status (NEVER returns the key)
  POST /api/ai/config                    ← Set BYOK Gemini key / enabled / model
  POST /api/agent                        ← Run one assistant turn {message, history, context}
```

### Request Guard (v2.8.3) — no CORS, by design
- Two `before_request` guards, in order: `_lan_only` (remote IP must be loopback / RFC1918 / `fc00::/7`), then `_same_origin_only`. The IP check alone can't see browser-driven attacks: a page the user visits reaches the API from the user's own browser, i.e. from `127.0.0.1` or the LAN.
- **No `CORS(app)` / flask-cors.** The SPA is served from the same origin and never needs it; a blanket CORS grant let any website read and write the API. Don't re-add it.
- **Host allowlist (DNS rebinding)**: `localhost`, a loopback/private/link-local IP literal (IPv4 or bracketed IPv6), or this machine's own name — hostname, `<hostname>.local`, FQDN, and, when `gethostname()` is fully qualified (`media-box.example.lan`, common on Linux/macOS), also its first label and `<first-label>.local` (`media-box`, `media-box.local` — the name mDNS advertises); an IP-literal hostname is never shortened (`_own_hostnames()`, cached per process; matching is case-insensitive). Anything else → 403 `Unrecognised Host header`. Extra local names (router DNS alias, hosts-file entry): `VIDCOL_ALLOWED_HOSTS=media.lan,nas.home` (comma-separated names, no port), then restart. This applies to uptime monitors too: a probe must use `localhost`, a loopback/private IP, or an allowed name (a container calling `host.docker.internal:7777` gets 403 until that name is listed).
- **Writes** (`POST`/`PUT`/`PATCH`/`DELETE`): 403 when `Origin` is present and ≠ `request.scheme://Host`, or `Sec-Fetch-Site: cross-site`. No `Origin` (curl, scripts) → allowed; the IP guard still applies. Consequence: behind an HTTPS-terminating reverse proxy the scheme seen here is `http`, so browser writes would be refused.
- **Cross-site reads**: every `/api` or `/api/*` request, any method, is 403 when `Sec-Fetch-Site` is `cross-site` or `same-site` (another port on this machine counts as same-site). An `<img>`/`<video>` on another page would otherwise GET the API: the body stays unreadable, but onload vs onerror leaks which services and paths exist, and an icon GET starts an outbound lookup. No header (curl, monitors), `same-origin` (the SPA's fetches, tile `<img>`, `<video>`) and `none` (typed URL, bookmark) pass. Paths outside `/api/` are not checked, so other sites can still link to the app. **Browsers send fetch metadata only to https and loopback origins** (`localhost`, `127.0.0.1`, `[::1]`), so this check is inert when the app is opened at a plain-http LAN IP (a phone on `http://192.168.x.x:7777`): there the GET still reaches the server (only an enabled service is ever looked up), and CORP (next bullet) is what keeps the answer from the other page.
- **Response isolation** (`_isolation_headers`, `after_request`, v2.8.3; it also runs for the guards' 403s, routing 404/405s and, outside testing, the 500 page): every `/api` and `/api/*` response, whatever its status, carries `Cross-Origin-Resource-Policy: same-origin`. The browser fails another origin's `<img>`/`<video>`/`<script>` load of it like a network error, so onload vs onerror no longer tells a 200 from a 404, with or without fetch metadata. Every `text/html` response gets `X-Frame-Options: SAMEORIGIN` (unless already set) and CSP `frame-ancestors 'self'`, so another site can't frame the SPA and trick clicks onto its one-click actions; a CSP a route set itself is kept and only gains `frame-ancestors` when it has none (the icon route's sandbox CSP is on an image, so it is untouched). By design, with no opt-out: no other origin can embed `/api/stream`/`/api/thumbnail` media (e.g. a Home Assistant card) or frame the app. Links, bookmarks, the desktop window (top-level `http://127.0.0.1:<port>`) and the SPA itself are unaffected.

### Frontend (app.js) State
```js
state = {
  folders: [],              // All folder metadata from API
  currentFolder: null,      // Currently browsed folder path
  currentVideos: [],        // Videos in current folder
  currentSourceIndex: null, // Which media source the current folder is from
  theaterClips: [],         // Clips in "My Theater"
  playlists: [],            // All saved playlists
  streamingServices: [],    // Launcher tiles {id,name,url,accent,enabled,custom}
  currentView: "browse",   // Active view: "browse" | "theater" | "playlists" | "streaming"
  searchQuery: "",          // Search filter text
  theaterPlaying: false,    // Whether theater playback is active
  workspaceOpen: false,     // Workspace fullscreen mode active
  workspaceClips: [],       // Clips currently in workspace
  workspaceSource: null,    // "theater" or "browse" (where workspace was opened from)
  loadedPlaylistName: null, // Name of loaded playlist (for auto-save)
}
```

### Views
1. **Browse** - Folder grid (home) or video grid (inside folder). Video cards are lazy `<img>` thumbnails from `/api/thumbnail/`; a preview `<video>` is created on hover (or pinned by Play All) and torn down after. Sidebar with folder tree. Click to open popup player.
2. **My Theater** - Multi-video grid with per-clip loop controls (m:ss format). Play All, Pause All, Mute/Unmute All. Add clips from browse view.
3. **Playlists** - Save/load/delete named playlists. Loading a playlist replaces Theater clips.
4. **Workspace** - Fullscreen mode (Browser Fullscreen API). Draggable + resizable panels (4-corner resize handles). Save/restore layout positions. Auto-tiles if no saved layout. Opened from Theater or Browse (any folder).
5. **Streaming** - Launcher tiles that open Netflix/Max/Disney+/etc. in a new tab. Nothing is embedded (see "Streaming Launcher Tiles" below). Managed in Settings > Streaming.

### Multi-Source System
- `data/config.json` stores multiple media root paths
- Settings UI (gear icon in sidebar) to add/remove sources
- Folders grouped by source in sidebar when multiple sources exist
- Path resolution: searches all roots in order, first match wins
- Backward compatible with existing theater/playlist clip paths
- **Flat vs nested roots (v2.5.6)**: `_source_folder_entries()` is the single builder for both `/api/folders` (sidebar) and `/api/sources` (Settings counts). A root holding videos **directly** becomes its own browseable entry (`path` = root's folder name); a root of subfolders exposes those; a root doing both exposes both. Detected from the filesystem at read time — the `collection` flag is still honored (flat, never descends) but no longer required.
- Flat-root clip paths are `"<root folder name>/<file>"`; `_resolve_video_path()` strips that leading segment **only when it names the root**.

### Video Prefetch Cache (app.js)
- Background-fetches videos into Blob URLs while user browses folders/Theater
- When workspace opens: if all videos are cached, plays all instantly (no stagger)
- Falls back to original staggered loading if not fully cached yet
- `prefetchCache.flush()` called on workspace close — revokes blob URLs, frees memory
- Context-aware: navigating to a different folder/view flushes old cache automatically
- Pure JavaScript (fetch + Blob + URL.createObjectURL) — works on all platforms
- Fetches one video at a time to avoid HDD seek thrashing. `flush()` bumps `_run` (v2.8.4): the old downloader is suspended at an `await`, and without that it would wake up and join the next folder's queue
- **Budget (v2.8.4)**: `MAX_BYTES` 1 GB, `START_DELAY` 1.5s. A folder known to be bigger is not prefetched at all (the instant start needs every clip); theater clips carry no size, so there the `Content-Length` header stops the queue

### Desktop Mode (Optional)
- `start_desktop.bat` / `python desktop.py` launches pywebview native window
- WebView2 backend on Windows, webkit on Mac/Linux
- Same Flask/waitress server runs in background thread
- No VLC integration (WebView2 airspace problem; the shelved `vlc_manager.py` was removed in v2.8.4)

### Workspace Layout Persistence
- Clip objects can have optional `wsLeft`, `wsTop`, `wsWidth`, `wsHeight` fields
- Saved to `theater.json` via Save Layout button (floppy disk icon)
- Auto-saved to loaded playlist when Save Layout is clicked (if a playlist is active)
- Restored on workspace open if layout data exists, otherwise auto-tiles
- Green flash animation on save button confirms save

## Common Commands
```bash
# Windows
install.bat          # First-time setup (creates venv, installs deps, auto-installs Python if missing)
start.bat            # Launch server (opens browser to localhost:7777)

# Linux/Mac
chmod +x install.sh start.sh
./install.sh         # First-time setup
./start.sh           # Launch server

# Manual
python server.py             # Start on default port 7777
python server.py 8080        # Start on custom port

# Tests (never against a live install's data/)
pip install -r requirements-dev.txt
mkdir -p /tmp/vc-test-data                             # MUST exist: server.py mkdirs subfolders of it at import
VIDCOL_DATA_DIR=/tmp/vc-test-data python -m pytest -q
```
- Without `VIDCOL_DATA_DIR`, `test_agent_loop.py`, `test_agent_bento_tools.py` and `test_thumbnail_headers.py` write `cache/`, `remux_cache/` and `service_icons/auto/` into the checkout's `data/` (and `config.json` on first run), and read a live install's config.
- `tests/test_icon_transport.py` runs a throwaway TLS server on `127.0.0.1` (random port) with a certificate generated per run, so no key material is in the repo. It needs `cryptography` (installed by `google-genai` → `google-auth`) and skips without it. It also covers the SSRF check at connect time against a fake DNS table (every dial recorded; a non-public one refused), a resolver that never answers, and a dead first address in front of a multi-connection TLS site; the per-run certificate also carries the DNS name `icons.test`.
- `tests/test_frontend_wiring.py` also runs real `app.js` sections under **node** against a fake DOM (skipped when `node` is not on PATH; GitHub-hosted runners have it). Sections are cut at their `// ── Title` headers, so renaming or merging `Bento grid`, `Navigation`, `Toast Notifications` or `Streaming (deep-link launcher tiles)` fails these tests on purpose. The bento tests run with and without a fake `ResizeObserver` whose `settle()` stands for a browser rendering step; timers are queued and flushed on demand, never slept on.
- **CI** (`.github/workflows/ci.yml`): ubuntu/windows/macos × Python 3.11/3.12 (6 legs; 3.10 dropped 2026-11-02 because yt-dlp 2026.10.26 requires 3.11), all steps under bash — imports, `py_compile`, a real `import server` + `GET /api/health` via the test client, then the full pytest suite. The secret scan matches key *value* shapes (not names like `GEMINI_API_KEY`) and fails the job; on a hit, remove the value AND rotate the key — git history keeps it. It scans every tracked file byte-for-byte; a file with a UTF-16/UTF-32 BOM is also decoded (one that doesn't decode is named in the log and treated as binary), and any other file containing NUL bytes is also scanned with the NULs removed (BOM-less UTF-16/32). Not covered: compressed or encoded content (zip, base64).

## Keyboard Shortcuts
- **Spacebar**: Play/pause video in popup modal or toggle all workspace videos
- **Escape**: Close popup modal, close workspace, close settings

## Important Implementation Details

### Video Streaming
- HTTP Range Request support for seeking (essential for large files)
- 1MB chunk streaming via generators
- WMV files get explicit `video/x-ms-wmv` content type
- The codec check (`_needs_remux`, ffprobe) is cached per path + mtime + size (v2.8.4). `_probe_needs_remux` raises when ffprobe gives no answer, because `lru_cache` never stores an exception; don't turn that into `return False`
- Cache-Control: public, max-age=86400

### Thumbnails
- Grid uses `/api/thumbnail/<path>` — ffmpeg poster frame (320px wide), generated on first request
- Cached responses: `Cache-Control: public, max-age=604800` + conditional ETag (304 revalidation)
- Placeholder (no ffmpeg / failure): `max-age=300`; partial files are removed on ffmpeg failure
- Frontend shows a styled fallback tile when the image errors OR decodes ≤1px wide

### Loop System
- Per-clip `loopStart`/`loopEnd` in seconds
- Uses `timeupdate` event listener on video elements
- Format: `m:ss` (e.g., "1:20" = 80 seconds)
- Supports `m:ss`, `h:mm:ss`, and raw seconds
- Theater hover preview (v2.4.1): mouseenter plays muted from the loop start (or 2s if no loop); mouseleave pauses + rewinds. Skips clips already playing (Play All safe)

### Drag & Resize (Workspace)
- Mousedown on panel (not buttons/handles/video) starts drag
- 4 corner resize handles (tl, tr, bl, br). Panels keep the clip's aspect (`aspectDragWidth`, shared with the popup; v2.8.4); `Shift` = free shape
- **Popup player**: no upper size. `popupSize({free})` fits to the screen only while the user hasn't resized; `free` is saved with the geometry, and `openWorkspace` scales a `free` entry bigger than the screen down to it (`workspaceGeometry`; popup and workspace share one saved entry per clip). The overlay scrolls, so an oversized window's corner stays reachable
- **Drags use `captureDrag()`**: Chromium swallows a `mouseup` that lands on a `<video controls>` play bar, which left a resize stuck to the mouse. Any new drag that can end over the player needs it (plus the `e.buttons & 1` check in the move handler)
- Bounds clamping: 50px minimum visible, top clamped at 0
- Minimum panel size: 200x150px
- z-index management: clicked panel goes to front
- `wsUserArranged` (v2.8.3): set by a real drag/resize (in `mousemove`, so a click that only raises a panel doesn't count); blocks the late-metadata re-tile until the next `autoTileLayout()` (Tile button, assistant `bento_workspace`, workspace opened without a saved layout)

### Toast Notifications
- z-index: 9999 (above all overlays including workspace at 500)
- Auto-dismiss after 2.5s with fade animation
- Types: info, success, error (color-coded left border)
- `toast(message, type, action)` — optional `{label, href}` adds a real `<a target=_blank rel="noopener noreferrer">`. Action toasts take clicks only while shown (the container is `pointer-events: none`; `.toast.has-action.show` is not, so a fading toast lets clicks through), last 10s, and close when the link is clicked. Only pass vetted https URLs.
- **`placeToasts()` keeps the stack clear of `#ai-orb` and the open `#ai-panel`** (v2.8.3). Their default corner is the same bottom-right, and a link toast over the orb swallowed its clicks (clicking the orb opened the service). It slides the stack left past them at the same height; with no room there it goes above or below them with the same right edge; failing that it clears the orb only, and in a window too small even for that it stays in its CSS corner. Clearance is `TOAST_CLEARANCE` (24px, more than the 20px slide-in), and it sets only inline `right`/`bottom`. It runs on every `toast()`, on window resize, and through a `MutationObserver` on the orb/panel `style` and `class`, so `assistant.js` needs no hooks. The z-index map still holds (toast 9999 above orb 9000): the toast is kept off the orb by position, not by layering.

### Bento Tile Sizing (v2.6.0)
- Tile width = whole grid column spans; height is ALWAYS derived from the clip aspect (`bentoSpan`), which is what guarantees alignment. Only the integer span is stored.
- **Theater** = fixed `repeat(12, 1fr)`. Default span comes from `theaterDefaultCols(count)` → 12/6/4/3, which renders identically to the old 1/2/3/4-column layout. **NEVER reintroduce an inline `grid-template-columns` on the theater grid** — it makes track width depend on clip count, so resizing one tile rescales every other tile.
- **Theater resize snaps to WHOLE-TILE multiples** of the default span (`snapTheaterSpan`/`theaterSpanSteps`, v2.6.1) — e.g. base 4 → only 4/8/12. Arbitrary spans leave a strip narrower than one tile, and dense packing can only place a tile where it FITS, so that strip is permanently dead space. Snapping is applied both during the drag AND in `applyBentoCols`, so sizes stored under a different clip count heal on render. Do not "restore" free-form spans.
- **Browse grid is deliberately UNTOUCHED**; a card spans 1–3 whole cards (default 1 = today's card). Do NOT halve the track to get finer steps: `auto-fill` can yield an ODD track count, which narrows every card while tiles-per-row stays the same — the metric that matters is tile WIDTH, not tiles per row.
- `bentoSpan(card, knownWidth)` — pass `knownWidth` during a resize drag; otherwise it measures `clientWidth`, which would be stale mid-drag without a forced reflow per frame.
- **The resize handle must be nested inside the media box** (`.theater-video-wrap` / `.video-thumb`), never a direct child of the tile: `bentoSpan`'s chrome loop sums `offsetHeight` over non-media children, and an absolutely-positioned element still reports its height, so a card-level handle silently inflates every tile's row span.
- Stored spans are clamped to the available track count at render time (narrow viewports) WITHOUT changing the user's stored choice. A `ResizeObserver` on `#video-grid` and `#theater-grid` runs `reclampBentoGrid()` 150ms after a grid's WIDTH last changed (v2.8.3; one timer, `scheduleBentoReclamp`, covers both grids and checks `.video-grid.bento, .theater-grid` when it fires). That catches a window resize, the sidebar toggle (it fires no window resize, and init collapses the sidebar at 641–1024px) and a view being shown again (0 → N). The window `resize` listener remains only as the fallback where `ResizeObserver` doesn't exist. `reclampBentoGrid()` sets every tile to `span 1`, reads the track count, then re-applies each stored span clamped to it (`reapplyBentoCols`), then row spans — so a narrower window re-clamps and a wider one restores. **NEVER clamp a resize against `gridTracks()` while oversized spans are still applied**: the resolved `gridTemplateColumns` includes the implicit columns the span itself created, so a 3-wide card in a 2-column grid reads 3 tracks and stays 3 wide. Hidden grids (no resolved tracks) are skipped: `switchView` re-clamps Browse (folder open) on return, and the theater re-renders via `loadTheater()`. The tile being dragged keeps its span (it is still set to `span 1` for the measurement); browse cards carry `data-path` for the `tileCols` lookup.
- **The grid observer compares width only** (`bentoGridWidth`, a WeakMap of `clientWidth`): a re-clamp's output is row spans, i.e. height, so reacting to height loops. Width 0 (view hidden) is recorded but not scheduled. `reclampBentoGrid()` records the width it clamped at, so `switchView`'s immediate Browse re-clamp (kept so scroll is restored against the fixed layout) isn't repeated when the observer then reports the grid shown. The containers are observed once — renders replace their children, never the containers; if you ever replace `#video-grid` or `#theater-grid`, observe the new element. Never observe tiles.
- **`#main` has `scrollbar-gutter: stable` — don't remove it.** A re-clamp changes grid height; if that could add or remove `#main`'s scrollbar, the grid width would change and set off another re-clamp (Chromium re-triggered twice before settling). Cost: a view that doesn't overflow is one classic scrollbar narrower on the right.
- Persistence: `bentoCols` on theater clips (travels with playlists), `tileCols` in `folder_layouts.json` per folder. Layout writes MERGE on both server and client — one entry holds both popup geometry and tile size.

## Streaming Launcher Tiles (v2.8.0)
- **Nothing is embedded, and that is not fixable.** Netflix returns `X-Frame-Options: DENY`; Max returns `frame-ancestors 'none'` — enforced by the *browser*, not the page, so no proxy or flag defeats it. Independently, their playback runs through EME/Widevine, which binds licences to a verified player on an authorised origin: even a frame that loaded gets no key. Circumventing that is DMCA §1201. **Do not re-attempt iframe embedding of Netflix/Max/Disney+/Prime.**
- YouTube, Vimeo and Twitch *do* publish embed endpoints (verified: no framing headers). If in-app embedding is ever added it is a separate feature and needs a `frame-src` CSP allowlist — the app's only CSPs today are `frame-ancestors 'self'` on HTML and the icon route's sandbox policy.
- `_streaming_services()` is the single builder for reads: saved list wins, missing defaults are appended (so upgrades add new services without wiping customisations). A hidden service stays in the list with `enabled: false`, which is why it isn't resurrected; a service *deleted* from the list re-appears by design. Invalid entries are dropped on read so a hand-edited `config.json` can't crash the app.
- **`_normalize_service()` is the ONE validator for reads AND saves** (v2.8.3): wrongly typed fields (non-string name/url/id, non-boolean `enabled`/`custom`) are dropped on read and a 400 on save, so anything a save accepts survives the next read. `_assign_service_ids()` claims explicit ids first, keeps derived ids off every shipped default id, and fits the `-N` de-dup suffix inside the 48-char limit.
- `POST /api/streaming` replaces the **whole list** — add, edit, reorder and hide share one write path, so there is exactly one place URL validation happens. Invalid entry ⇒ the whole payload is rejected (no silent partial save); a non-object body ⇒ 400.
- **Settings rows resolve their service by id at event time** (`currentStreamingService`, `moveStreaming(id, delta)`). Every persist swaps in fresh objects from the response, so a `svc` captured at render is stale after the first save — editing it changes nothing that gets posted.
- **Validation is the security boundary**: https only, no embedded credentials, no control chars, ≤2048 chars, ≤100 services; accents must be six-digit hex (they land in an inline CSS custom property). A `javascript:`/`data:` URL here would be script execution in the app's own origin — the client-side check is defence in depth, never the only gate.
- Tiles are `<a rel="noopener noreferrer" referrerpolicy="no-referrer" target="_blank">`. Dropping `noopener` hands the opened page `window.opener` and lets it navigate this app away (reverse tabnabbing).
- **No logo assets in the REPO** — icons are fetched at runtime into `data/service_icons/` (gitignored), so the public repo still ships zero third-party marks and the app stays offline-capable after the first fetch. Custom services also get a stable accent hashed from their name, used behind/around the icon.
- **Icon resolution order** (`_icon_candidates`): every candidate is sorted by rank, highest first. A homepage `<link rel="...icon...">` ranks by the largest size in its `sizes` attribute; a bare `apple-touch-icon` scores 180 and a plain `icon` 2. `/apple-touch-icon.png` ranks 150, `/apple-touch-icon-precomposed.png` 149, and `/favicon.ico` comes last unless the page links it higher. A URL that is both linked and standard is tried once, at its better rank. First candidate that returns an allow-listed image type wins. The HTML parse is load-bearing: Netflix serves nothing at the standard paths.
- **At most `ICON_MAX_CANDIDATES` (8) per lookup.** The two standard paths and `/favicon.ico` always keep their slots (v2.8.3), so the cap drops only page links — at most 5 are kept. Non-https hrefs don't take a slot. Example: a page with a bare `apple-touch-icon` `/touch.png` plus icons sized 512/384/256/192/167/152 → `i512`, `i384`, `i256`, `i192`, `/touch.png` (180), `/apple-touch-icon.png`, `/apple-touch-icon-precomposed.png`, `/favicon.ico`; `i167` and `i152` are cut.
- **Never run a regex or a whole-document `HTMLParser` over fetched HTML** (v2.8.3). The page comes from whatever host a service URL names, so it is hostile input: the old `<link>` regexes were quadratic on unterminated tags, and whole-page `HTMLParser` is too on CPython 3.11.9 — both hold the GIL, so one crafted page stalls every waitress thread. `_icon_links()` cuts each `<link` at the next `>` within `ICON_LINK_TAG_MAX` (2048) chars and parses only that fragment, at most `ICON_MAX_LINKS` (64) icon tags per page.
- **User drop-in beats everything**: `data/service_icons/<id>.png` (user) is checked before `data/service_icons/auto/<id>.*` (fetched). Needed for Crunchyroll (serves no discoverable icon) and Prime Video (48px max). **Settings → Refresh Icons** `DELETE`s the fetched copies and re-renders.
- **`GET /api/service-icon/<id>`** fetches on first request, 404 = "render text only" (the `<img>` removes itself on error). **Only a configured AND enabled service is ever looked up** (`_icon_lookup_target`, checked before the per-id lock and again inside it): a hidden or unknown id gets 404 `Unknown or hidden service` with no outbound request and no miss marker. A drop-in, or a file cached before the service was hidden, is still served. Served `Cache-Control: no-cache` + a strong ETag that is a sha256 (first 32 hex chars) of which file it is (drop-in vs fetched; the name picks the Content-Type) plus every byte of it (`_icon_etag` → `_icon_file_digest`), so a refetch or new drop-in always gets a new ETag and an unchanged icon costs a 304. The digest is cached per path under `(st_size, st_mtime_ns, st_ctime_ns, st_ino, st_dev)`, but only once the file's mtime and ctime are `ICON_DIGEST_SETTLE_NS` (2s) old (git's "racy index" rule, via `_icon_wall_ns`): Linux stamps files from a coarse kernel clock, so a same-size refetch within one tick (even on the inode just freed) has identical metadata, and any later write stamps a newer mtime/ctime than a cached key. No `Last-Modified` (a one-second date would let `If-Modified-Since` 304 a same-second refetch). The route opens the file once and takes the fstat, the digest and the body from that one handle, so a concurrent DELETE or refetch can't 500 it or pair new bytes with an old ETag; `Content-Length` is set on 200, and a `Range` request gets a full 200. Residual: on Windows `st_ctime` is the creation time, so rewriting a drop-in in place at the same size AND restoring its mtime keeps the old ETag until Refresh Icons or a real edit. `nosniff` + the sandbox CSP stay on both 200 and 304. **`DELETE`** clears only the *fetched* copy and the miss marker (`_clear_fetched_icon`) — never the user's file.
- **Tile icon URLs are `serviceIconUrl(id)` = `/api/service-icon/<id>?v=2`** (`ICON_URL_REV`, app.js). v2.8.2 served icons with a 7-day `max-age` under the bare URL, and a browser keeps using such an entry without asking the server; a URL those entries can't match retires them. Bump `ICON_URL_REV` only if icon caching changes again. `iconBust` (`&t=<ms>`, set by **Refresh Icons**) is still needed: within one page an `<img>` with an unchanged URL may reuse the image already decoded for that document without revalidating. The route ignores the query.
- **Icon cache writes**: `_write_icon_atomically()` = `mkstemp` beside the target (dot-prefixed, never matches a lookup) + `os.replace()`, so a failed write leaves nothing behind; miss markers are written the same way, so a failed write can't leave an empty marker (= a 24h miss). A failed icon or marker write (disk full, a temp file locked by AV or a sync client, ACLs) is logged (file name + strerror only) and holds that id off **in memory** for `ICON_WRITE_RETRY` (5 min, `_icon_write_failed_until`, checked in `_fetch_service_icon`): no `.miss` is written, so a passing disk problem can't hide the icon for a day, and renders don't each repeat the outbound lookup meanwhile. `_clear_fetched_icon` (Refresh Icons, re-point, remove) drops the hold; a restart forgets it. A temp file that can't be removed is logged too. A per-service-id lock (`_icon_lock`) re-checks the cache before fetching, so parallel first requests share one fetch; the route resolves the service *inside* that lock, so a request queued behind a lookup uses the URL saved meanwhile. The cache is keyed by id, so `POST /api/streaming` clears the fetched icon + miss marker of any service whose **origin** changed or that was removed (a path-only change keeps it).
- **A clear wins over a lookup in flight** (v2.8.3). Each looked-up id has a generation (`_icon_generations`) that every clear (`POST /api/streaming` re-point/remove, `DELETE` for Refresh Icons) bumps without taking the per-id lock. A lookup reads the generation BEFORE it reads the service's URL, and writes its icon or miss marker only inside `_icon_commit()` if the generation is unchanged; otherwise it discards the result and the GET returns 404. `_icon_commit_lock` is held only for that check plus the local write.
- **Removing a cached file never raises** (`_discard_icon_file`). A file locked on Windows (open handle, AV scan, sync client) is logged via the Flask logger (file name + strerror), left in place, and marked stale in memory (`_icon_stale`), so `POST /api/streaming` can't 500 after the config is already saved. A stale path is never served (`_find_service_icon` skips it) and never counts as a miss (`_icon_miss_stands`), so a re-pointed service never gets the old site's icon or miss marker and the next request looks it up again; a successful `os.replace` onto that path (`_write_icon_atomically`) or a later successful/not-found unlink makes it current again. Every committed lookup result (icon or miss) also retries the unlink of the id's other stale files, under `_icon_commit_lock` so it can't delete a file a concurrent lookup just wrote (`_sweep_stale_icons`); without it a leftover of another type would outlive the in-memory mark. While the replacement can't be written (still locked) the tile is text-only (the write hold above). A restart before the next lookup, or after one that committed while the file was still locked, forgets the mark, so a locked file that was never removed or replaced is served (or honoured as a miss) again until the next Refresh Icons or re-point.
- **SSRF is the real risk here `[HIGH]`** — the server fetches URLs derived from user-editable entries. `_host_is_public()` resolves the name and requires EVERY returned address to be public. **The connect dials only what that check saw** (v2.8.3): one `_IconLookup` per icon lookup resolves each host once (keyed on the lowercased name; a failure is cached too), and both `_host_is_public(host, lookup, deadline)` and `_icon_connect` read that one answer. `_icon_connect` refuses the whole host unless every address in it passes `_is_public_ip`, then dials `(ip, port)` from that answer — so a second DNS answer (rebinding) never reaches the dial, and neither does a differently spelled host (urllib connects to the `%XX`-unquoted name; `_icon_http_get` refuses any hostname containing `%` before resolving it). Only the hop to an https proxy is exempt (`public_only=not _tunnel_host`): the proxy may sit on the LAN and resolves the target itself, so through a proxy the pre-check is the only address check (residual `[LOW]`). `_is_public_ip()` needs BOTH `is_global` AND none of `is_private`/`is_loopback`/`is_link_local`/`is_multicast`/`is_reserved`/`is_unspecified`/`is_site_local`: the flags alone miss CGNAT `100.64.0.0/10` (Tailscale), and `is_global` alone is True on some Python versions for addresses that must be refused. `is_link_local` is what blocks `169.254.169.254`. **NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`) is always refused**, even when it embeds a public IPv4 — an explicit first check, not left to `is_reserved`. Cost: on a DNS64/NAT64-only network, icons from IPv4-only hosts can't be fetched. `_embedded_ipv4()` unwraps IPv4-mapped, 6to4 and Teredo (server + client); a private embedded IPv4 makes the address non-public. Redirects are handled MANUALLY (`_NoRedirect`) so every hop is re-checked. https-only, 2MB cap, 4 redirects, truncated bodies refused, image content-type allow-list. Negative cache (`_icon_miss_stands`): `ICON_MISS_TTL` 24h for a definite miss; `ICON_TIMEOUT_MISS_TTL` 1h (marker body `timeout`) when anything in the lookup timed out (DNS, connect, TLS, a read), DNS answered `EAI_AGAIN`, or the budget ran out (`_IconLookup.timed_out`, `_icon_is_timeout`). Any other DNS failure is a definite miss — an offline Windows machine often reports 11001 (`EAI_NONAME`), so that still costs a day unless Refresh Icons is used. **Do not "simplify" this by letting urllib follow redirects.**
- **Icon lookup deadline**: one **20s `ICON_BUDGET` for the whole lookup** (homepage + candidates + redirects), DNS included. `getaddrinfo` takes no timeout, so `_icon_getaddrinfo` runs it in a daemon `icon-dns` thread and stops waiting when the budget is spent; a late answer is dropped. `_DeadlineHTTPSConnection` (via `_DeadlineHTTPSHandler`) re-arms every blocking socket call — connect to each resolved address (`_icon_connect`), TLS handshake, request, status line, headers, chunk-size lines and trailers, body — to `min(ICON_TIMEOUT 12s, time left)` and raises once the deadline passes; bodies are read with `read1()` in 64KB chunks with the deadline also checked between them. **Connect per address**: each address with another one behind it gets at most `ICON_CONNECT_SLICE` (4s); the last or only address keeps the full op timeout, so a slow single-address host behaves as before. A dead first address (blackholed IPv6, one dead CDN edge) therefore leaves time for the next, and the address that accepts moves to the front of the lookup's answer (`_IconLookup.prefer`), so the lookup's later connections dial it first. Cost: a first address that needs more than 4s to accept falls through to the next. A resolver that never answers still holds that request's worker thread for up to `ICON_BUDGET` and leaves one `icon-dns` thread until the OS resolver gives up; that miss is then cached for 1h. Certificate + hostname verification come from `_icon_tls_context()` (`create_default_context()` + ALPN `http/1.1`, what urllib used). https-proxy `CONNECT` tunnels still work. It relies on http.client's private `_tunnel_host`/`_tunnel()` (unchanged 3.10–3.13).
- An `http.client` `HTTPException` while opening a candidate (bad or HTTP/2 status line, >100 headers, an overlong header line, `InvalidURL` such as a space in an icon href) counts as a failed candidate, never a 500 — as does a redirect `Location` that `urljoin` can't parse (Python 3.10 has no `http_error_308`, so a 308's raw `Location` reaches `_icon_http_get`'s redirect branch unparsed).
- Assistant: `open_streaming_service` (UI command) resolves exact name → id → partial name → hostname; an empty name matches nothing. `openStreamingService()` is async — it fetches `/api/streaming` (data only, no render) when `state.streamingServices` is empty, as on a fresh load. It calls `window.open` only while `navigator.userActivation.isActive`; otherwise it shows a toast with an **Open <service>** link. With `noopener`, `window.open` returns `null` even on success, so a null result never means "blocked". The system prompt lists only *enabled* services (as a JSON array) so the model won't offer one you don't have; a hidden service is still launchable if you name it explicitly.

## z-index Layer Map
```
Topbar (sticky):      20
Overflow menu:        60   (inside #topbar stacking context)
Mobile tab bar:       90   (phone ≤640px only)
Folder sheet:         95
Modal overlays:      100   (.modal-overlay: settings, save-playlist, URL, new-collection, folder-dl)
Import modal:        110
Tooltips:            300
Video popup overlay: 400
Folder picker:       450
Workspace overlay:   500
Workspace toolbar:   510
AI orb / panel:     9000 / 9001
Toast container:    9999
```

## Data Files (Never Commit, User-Specific)
- `data/config.json` - media source paths, branding, AI key, **streaming launcher tiles** (machine-specific)
- `data/theater.json` - current theater state (clips, loops, layouts)
- `data/playlists.json` - saved playlists
- `data/clip_names.json` - in-app display labels keyed by clip path (disk files never renamed; applied to /api/videos, /api/playlists, and ALL theater responses via `_theater_json()`)
- `data/folder_layouts.json` - per-folder, per-clip popup geometry AND bento tile sizes (`tileCols`); saves MERGE, never overwrite
- `data/*.json.bak` - copy of the last save (v2.8.4), written before the live file; `_load_json` reads it when the live file is damaged. `config.json.bak` holds the AI key too. No temp file + rename here on purpose: renames in a cloud-synced folder make "name clash" copies
- `data/thumbnails/` - generated poster frames
- `data/service_icons/` - **your own** streaming icons, `<service-id>.png` (drop one in to override)
- `data/service_icons/auto/` - fetched icon cache + `.miss` negative-cache markers (empty = definite miss, 24h; `timeout` = the lookup timed out, 1h) (written atomically; a stray `.<id>.*.tmp` is a crashed write and safe to delete)

## Portability & Cross-Platform Transfer
- No hardcoded paths in code (config-driven)
- **Windows → Mac/Linux transfer**: Files may get `root` ownership. Fix with:
  `sudo chown -R $(whoami) "/path/to/Video Collection"`
- `install.bat` auto-installs Python via winget on Windows
- `install.sh` detects Linux/Mac, uses apt/dnf/pacman/brew
- `start.bat` uses `cd /d "%~dp0"` for shell:startup folder compatibility
- `.gitignore` covers venv/, __pycache__/, thumbnails
- When zipping: manually exclude `venv/` folder (gitignore is git-only)

## Branding / Personalization
- Site name and theater name are customizable (stored in `data/config.json`)
- Install scripts prompt the user on first run ("What do you want to call your site?")
- Also changeable anytime via Settings > Personalization in the web UI
- `GET /api/branding` returns current names, `POST /api/branding` updates them
- JS fetches branding on init via `loadBranding()`, applies to all DOM elements via `applyBranding()`
- Defaults: siteName="My Collection", theaterName="My Theater"
- Internal code uses "theater" (function names, IDs, routes, variables) — don't rename those

## AI Assistant (Gemini, BYOK)
- Floating cyan orb (default bottom-right) → glass chat panel. Natural-language control: loops, playlists, downloads, theater/playback, search, Q&A.
- **Movable + resizable (v2.4.0)**: drag the orb anywhere (click = open chat, >5px = drag); panel anchors to the orb and auto-flips to stay on-screen; top-left grip resizes the panel. Position/size persist in localStorage (`aiOrbPos`, `aiPanelSize`); double-click orb = reset to default corner. A dragged panel is pinned via `aiPanelPos`; resizing a pinned panel from the top-left grip also updates `aiPanelPos` (v2.8.3), or it jumps back on reopen/window resize.
- **BYOK**: key resolves `GEMINI_API_KEY` env var first, then `geminiApiKey` in git-ignored `data/config.json`. End users paste their own key in **Settings → AI Assistant**; the key is never returned by the API.
- Backend `ai_agent.py` (tool schema, system prompt, Gemini function-calling loop, executors). Frontend `static/assistant.js` + `static/assistant.css`. Model default `gemini-3.6-flash` (`DEFAULT_MODEL`; override in `aiAssistant.model`).
- Two tool types: **server actions** (loops/playlists/downloads — reuse existing routes) and **UI commands** (play/pause/mute/workspace/switch-view — run by `app.js` globals). A per-request context snapshot resolves "the third clip", "this" (open clip), and "save this playlist" (loaded playlist); every reference is re-validated server-side.
- **Resolve-by-name → act-by-path**: `resolve_refs()` matches the user's words against the CONTEXT names (which carry in-app labels from `/api/videos` + `/api/theater`), then executors act on the clip's `path`. This is why renamed clips "just work" — and why the AI sees labels without them being on disk.
- **Custom theater name (v2.5.4)**: `theaterName` rides in the context + system prompt, so "add these to my theater" maps to the theater tools. Frontend sends `state.theaterName` from `buildContext()`.
- **Bulk add (v2.5.4)**: `add_to_theater` accepts `'all'`/`'everything'` → adds every video in the current folder via `_srv_add_many_to_theater()` (one load+save, dedupes, reports count/skipped).
- **Model: `gemini-3.6-flash`** (pinned, v2.7.0). Chosen for multi-step tool calling (Terminal-Bench 2.1 78.0 vs 54 for the lite tier, ~17% fewer output tokens). Override via `aiAssistant.model` with a **versioned** name: google-genai 3.x talks to Gemini API v1, which 404s the `gemini-flash-latest` / `gemini-pro-latest` aliases (`Model is not found ... for api version v1`). `data/config.example.json` sets no model, so fresh installs get the default.
- **NEVER send function results as `role="tool"`** — newer models 400 with `Role 'tool' is not supported`. Use `role="user"` for the function-response parts (documented shape, works across versions).
- **`applyRefresh()` must run BEFORE queued UI commands** in `assistant.js`. Otherwise a turn like "load playlist X and open the workspace" opens the workspace on the *old* clips. The UI commands are then **awaited one at a time**, in the model's order (v2.8.3): `open_streaming_service` may have to fetch the service list first.
- **Layout design (v2.7.0)**: `set_tile_size` takes a LIST so the model composes a whole layout in one call; sizes are relative (`small`/`medium`/`large`/`hero`/`full`) and map to whole-tile multiples of `_theater_base_cols(count)`, mirroring `theaterDefaultCols` in app.js. `create_folder` deliberately returns `needs_location` + the available roots rather than guessing a drive.
- **Streaming (v2.8.0)**: `open_streaming_service` launches a service in a new tab; `switch_view` gained `streaming`. `_streaming_names()` injects the *enabled* service names into the prompt so the model only offers configured ones, and the prompt states plainly that these can't play inside the app. Names are user-editable, so they go in as a JSON array labelled as data (`json.dumps`), never as free text. `execute_tool` still just queues `open_streaming_service` without resolving the name — the frontend toast is the honest outcome.
- No destructive deletes via chat.
- **Privacy — what reaches Google Gemini** (README → Privacy lists it for users; update both when adding a tool or a context field): the chat (the new message + up to 10 earlier messages of the session, both sides, `_to_contents`); the system prompt (`build_system_prompt`: `theaterName`, the enabled streaming tile names from `_streaming_names()` — names only, never URLs — and the CONTEXT JSON: `workspaceOpen`, `currentView`, `currentFolder`, theater clips and open-folder videos with name/path/folder/filename/loops/`bentoCols`, `openVideo`, playlist names, `loadedPlaylist`; `currentSourceIndex` is posted but left out of the prompt); and every tool result. Clip paths are relative to their media root (`Folder/file.mp4`, `cache/<hash>.mp4`), but `create_folder` returns the media roots' **absolute** paths (`needs_location`) and the new source's absolute path; `search_videos` walks every file under every root, hidden and excluded folders included (up to 25 names + parent-folder names); `list_folders`, `list_videos`, the playlist tools and errors (yt-dlp, `create_collection`) return names and messages.

## Dependencies
`requirements.txt` (exact):
```
flask==3.1.3
waitress==3.0.2
pywebview==6.2.1
yt-dlp==2026.12.12
google-genai==3.6.1
```
- Optional at runtime: `pywebview` (desktop native window mode), `yt-dlp` (URL video downloads), `google-genai` (AI assistant, Gemini BYOK).
- `requirements-dev.txt`: `pytest==9.1.1` (test suite only).
- **No flask-cors** since v2.8.3 (see Request Guard). Older venvs may still have it installed; nothing imports it.

No frontend dependencies. No build step. No npm.

## NEVER DO THESE
| # | DON'T | DO INSTEAD |
|---|-------|------------|
| 1 | VLC overlay windows over WebView2 | WebView2 airspace problem — GPU surfaces fight. Use HTML5 `<video>` |
| 2 | Put a name, title or path into an `innerHTML` template raw | `esc()` it (titles come from other sites); `test_frontend_behaviour.py` scans every template |
| 3 | Toast z-index lower than workspace | Toast z-index must be 9999 (above workspace 500) |
| 4 | Hardcode media paths | Use `data/config.json` mediaPaths array |
| 5 | `start.bat` without `cd /d "%~dp0"` | Required for shell:startup folder compatibility |
| 6 | Trust user-supplied paths because LAN guard is on | Defense-in-depth: reject `..`/absolute paths AND verify resolved path lives inside an allowed root via `_is_contained()` |
| 7 | Ship static asset changes without bumping `?v=` | Bump the `?v=` query on css/js links in index.html — browsers heuristic-cache unversioned assets |
| 8 | Call `renderTheater()` after mutating one tile | Full rebuild re-creates every `<video>` → all clips reload/flicker. Mutate the DOM in place + FLIP-glide (see `swapTheaterClips`/`removeTheaterClip`). Needs `void grid.offsetHeight` between Invert and Play or transforms strand |
| 9 | `return jsonify(data)` from a route returning theater clips | Use `_theater_json(data)` — theater.json holds the name from when the clip was added, so any raw response reverts in-app labels. Same for adopting a mutation response into `state.theaterClips`: splice locally instead |
| 10 | Compute a count separately from the list it describes | Settings showed `0 folders, 0 videos` for perfectly valid sources because `/api/sources` re-implemented the sidebar's folder scan. Derive both from one helper (`_source_folder_entries()`) so they can't drift |
