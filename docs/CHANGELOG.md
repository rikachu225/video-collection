# Changelog

## v2.8.4 - 2026-12-30
### Added
- **Clip windows of any size.** The popup player snapped back to 95% x 92% of the browser window on release. It now keeps whatever size you give it: the corner drag holds the clip's shape live, **−/+** buttons keep going where the mouse runs out of screen, and an oversized window scrolls. The size is remembered (`free: true` in `folder_layouts.json`); a clip never resized still opens fitted to the screen, as does every clip on screens up to 1024px. Workspace panels keep the clip's shape too, which also lifts their old height limit (the screen); hold `Shift` for a free shape. A popup enlarged past the screen is scaled down to it when its clip opens in the workspace.

### Security
- **Names are escaped everywhere they enter HTML `[MED]`.** Clip titles, file, folder, playlist and source names went into `innerHTML` templates raw. A title comes from the site a URL was downloaded from, so a hostile page could run script in the app's origin. Every interpolation now goes through `esc()`, and a test scans every template. This also fixes names containing quotes, and apostrophes turning into `&#39;` when a clip was renamed and then added to the theater.

### Fixed
- **A crash while saving could wipe playlists or the theater `[LOW]`.** The live file was emptied before it was rewritten; a truncated file read as "no data" and the next save made that permanent. Each save now writes `<file>.json.bak` first, and a damaged file is read from it. The copies are git-ignored and removed by the installers (`config.json.bak` holds the AI key too).
- **Every folder switch left one more background downloader running.** Six folders opened meant six parallel downloads. A flush now retires the old one.

### Performance
- **Background downloads are capped at 1 GB and wait 1.5s.** Opening a folder used to download all of it, whatever its size. A folder over the cap now streams on demand, and clicking through folders downloads nothing.
- **Playing and seeking no longer run `ffprobe` per request.** The codec check is remembered per file version (path, mtime, size); a failed check is not.
- **Folder scans use `os.scandir`**, which returns file types with the listing instead of asking the disk about each file.
- **Grid renders measure the page once** instead of once per card.

### Removed
- `vlc_manager.py` (unused since it was shelved), the old single-player view, `isDirectVideoUrl`, `gradient_chars`, the always-empty legacy media root, and three unused CSS variables.

## Dependencies and Python 3.11 - 2026-11-02
### Changed
- **Python 3.11 is now the minimum.** yt-dlp 2026.10.26 requires it, and yt-dlp has to keep updating as sites change, so pinning an older release was not an option. CI now runs Python 3.11 and 3.12 on Ubuntu, Windows and macOS. Python 3.10 installs fail when pip reaches `yt-dlp`.
- yt-dlp 2026.8.19 -> 2026.10.26. google-genai 2.25.0 -> 2.33.0.
- **google-genai 2.34.0 -> 3.6.1 (major).** 3.0 makes Gemini API `v1` the default (was `v1beta`), and `v1` does not serve the `gemini-flash-latest` / `gemini-pro-latest` aliases: the assistant answered `Assistant error: 404 NOT_FOUND ... Model is not found: models/gemini-flash-latest for api version v1`. The default model `gemini-3.6-flash` works on `v1`, including the assistant's tool declarations (checked live). `data/config.example.json` no longer sets `aiAssistant.model`, so fresh installs use the default, and a test keeps a `-latest` alias out of it. 3.x also replaces `httpx` with `httpx2`; nothing here imports `httpx`.

### Upgrade note
- If your `data/config.json` sets `aiAssistant.model` to `gemini-flash-latest` (the old example value) or another `-latest` alias, delete that line or set a versioned name such as `gemini-3.6-flash`, then restart the server.

## v2.8.3 - 2026-09-27
### Security
- **No more CORS: browser requests must come from the app's own origin `[MED]`.** `CORS(app)` let any website the user visited read and write this API, and the IP-based LAN guard can't tell a hostile page from the app — both arrive from the user's own browser, so from `127.0.0.1` or the LAN. `flask-cors` is removed from `requirements.txt`, and a new `_same_origin_only` guard runs after the LAN guard. The `Host` header must be `localhost`, a loopback/private/link-local IP literal, or this machine's own name (hostname, `<hostname>.local`, FQDN, and for a fully qualified hostname such as `media-box.example.lan` also `media-box` and `media-box.local`, the name mDNS advertises) — that blocks DNS rebinding. `POST`/`PUT`/`PATCH`/`DELETE` are refused when `Origin` differs from the app's own `scheme://host` or `Sec-Fetch-Site` is `cross-site` — that blocks cross-site writes. Requests that send neither header (curl, scripts) are left to the IP guard. Opening the app by LAN IP, `localhost`, `127.0.0.1`, `[::1]` or the desktop window is unaffected; any other local name (a router DNS alias, a hosts-file entry, a monitor's `host.docker.internal`) now gets a 403 until it is listed in `VIDCOL_ALLOWED_HOSTS=media.lan,nas.home`. README's Security Notice now documents this.
- **Other sites can no longer probe the API through `<img>`/`<video>` `[MED]`.** Such a GET can't read the body, but onload vs onerror leaked which custom services and library paths exist, and a GET of `/api/service-icon/<id>` started an outbound lookup. Every `/api` and `/api/*` request, any method, is now refused when `Sec-Fetch-Site` is `cross-site` or `same-site` (another port on this machine counts as same-site). No header (curl, monitors), `same-origin` (the app itself) and `none` (a typed URL or bookmark) pass, and pages outside `/api/` are not checked, so other sites can still link to the app. Browsers send this header only to https and loopback origins, so on a plain-http LAN IP such a request still reaches the server (only an enabled service is ever looked up). That case is closed on the browser side instead: every `/api` response, whatever its status (200, 304, 4xx, the guards' 403s, a 500), now carries `Cross-Origin-Resource-Policy: same-origin`, so the browser fails another site's `<img>`/`<video>` load of it like a network error and onload vs onerror reveals nothing. By design, no other origin can embed the app's videos or thumbnails any more (a Home Assistant card, for example); links, bookmarks, the desktop window and the app itself are unaffected.
- **Other sites can no longer frame the app `[LOW]`.** Any page could load the app in an `<iframe>` and trick clicks onto its one-click actions (hide a folder, Refresh Icons, load a playlist), getting around the cross-site write refusal because the framed app's own requests are same-origin. Every HTML response now carries `X-Frame-Options: SAMEORIGIN` and `Content-Security-Policy: frame-ancestors 'self'`; a CSP a route sets itself keeps its directives and only gains `frame-ancestors`. The desktop window loads the app top-level and is unaffected.
- **Hidden services were still looked up `[LOW]`.** README Privacy promised that hidden services are never looked up, but any GET of `/api/service-icon/<id>` for a hidden built-in fetched its icon (8+ outbound requests). A lookup now starts only for a configured and enabled service; a hidden or unknown id is a 404 with no outbound request and no miss marker. A drop-in, or an icon cached before the service was hidden, is still served. The app itself never requested hidden icons, so nothing visible changes.
- **The icon fetcher's SSRF guard let CGNAT and tunnelled IPv4 through `[MED]`.** `_is_public_ip` only checked the refusal flags, and none of them is set for `100.64.0.0/10` (the range Tailscale uses). It now also requires `is_global` (plus `is_site_local` for deprecated `fec0::/10`), and an IPv6 address that embeds an IPv4 one — IPv4-mapped, 6to4, Teredo (server and client) — counts as public only if the embedded IPv4 does. NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`) is refused outright, even when it embeds a public IPv4, by an explicit check that doesn't depend on `is_reserved`; on a DNS64/NAT64-only network, icons from IPv4-only hosts therefore can't be fetched. The docstring that credited `is_private` with covering CGNAT is corrected.
- **The icon fetcher dials only the addresses its SSRF check approved `[LOW]`.** The check and the connect resolved the host separately, so a DNS answer that changed in between (rebinding, the residual noted in v2.8.1) reached the dial unchecked, and so did a percent-encoded host: `urlparse` keeps `%2e` in the name the check resolved, while urllib connects to the unquoted name. One `_IconLookup` per lookup now resolves each host once, and the check and the connect both read that answer; `_icon_connect` refuses the host unless every address in it is public and dials exactly those addresses. A hostname containing `%` is refused before it resolves. Only the hop to an https proxy is exempt, because the proxy resolves the target itself.
- **A hostile homepage could freeze the server for minutes `[MED]`.** The regexes that pulled `<link rel="icon">` tags out of a fetched page backtracked quadratically on unterminated markup, and parsing holds the GIL, so one crafted page stalled every waitress thread. Handing the whole page to `html.parser.HTMLParser` is no cure: on CPython 3.11.9 it rescans to the end of the input from every later `<`. `_icon_links()` now cuts each `<link` at the next `>` within 2048 chars and parses only that bounded fragment, at most 64 icon tags per page, so the work is linear in the page size. Ranking is unchanged.
- **Each icon lookup has an overall time and request budget `[LOW]`.** `ICON_TIMEOUT` (12s) applied per socket call, and http.client reads the status line, headers and chunk framing through many small reads, so a server sending one byte at a time could hold a worker thread (and every request queued on that service's lock) for as long as it kept going. One 20s `ICON_BUDGET` deadline now covers the homepage, every candidate and every redirect, and it is enforced on every blocking socket call: `_DeadlineHTTPSConnection` re-arms the timeout to the time left before each connect (all resolved addresses share the deadline), TLS handshake, send and receive — request, status line, headers, chunk-size lines, trailers and body — and fails once the deadline has passed. DNS is inside the budget too: `getaddrinfo` takes no timeout, so it runs in a worker thread that the lookup stops waiting for when the budget is spent. Each host is resolved once per lookup and a failure is remembered, so a service whose host doesn't resolve fails once instead of once per candidate (measured with DNS taking 2s to fail: 4 resolutions and 8s per icon before, 1 and 2s now). When a host has several addresses, each one but the last may take at most 4s (`ICON_CONNECT_SLICE`) to connect, and the one that accepts is dialled first for the rest of the lookup, so a dead first address (a blackholed IPv6 route, one dead CDN edge) can't eat the budget: v2.8.2 found such a host's icon slowly, and a 20s budget with a 12s wait per dead dial would have made it a miss. A lookup that timed out anywhere, got a DNS "try again" (`EAI_AGAIN`) or ran out of budget is negative-cached for 1h (`ICON_TIMEOUT_MISS_TTL`, marker body `timeout`) instead of 24h, since the site may be fine. Certificate and hostname checks are unchanged, and https proxies still work. Bodies are still read with `read1()` in 64KB chunks. A body shorter than its `Content-Length`, and `IncompleteRead`/`HTTPException`, now count as failures instead of a truncated body being cached or an exception surfacing as a 500 — including an `HTTPException` raised while the connection is opened (a bad or HTTP/2 status line, more than 100 headers, an overlong header line, or `InvalidURL` for a space in an icon href), which returned a 500 and recorded no miss. So does a redirect whose `Location` can't be parsed: Python 3.10 has no 308 handler, so a 308 with `Location: https://[bad/` escaped as a 500 on every render.
- **At most 8 icon URLs per lookup `[LOW]`**, so a page declaring hundreds of icons can't turn one lookup into hundreds of third-party requests. `/apple-touch-icon.png`, `/apple-touch-icon-precomposed.png` and `/favicon.ico` always keep their slots; the cap drops only page links (at most 5 kept), and non-https hrefs don't take a slot.
- **Assistant: streaming service names reach the system prompt as a JSON array**, labelled as data, instead of comma-joined free text that a crafted service name could use to append instructions.

### Fixed
- **Settings → Streaming only saved the first edit.** Every save replaces `state.streamingServices` with fresh objects from the server response, but each row kept editing the object it was rendered from — so the second toggle, URL edit or delete changed an object nothing posted (delete even toasted success), and ↑/↓ used a captured index. Rows now look their service up by id when the event fires (`currentStreamingService`), delete filters by id, and `moveStreaming(id, delta)` moves by id, so repeated clicks work.
- **"Open Netflix" failed on a fresh page load.** Only the Streaming view and Settings filled the service list, so the assistant's `open_streaming_service` matched nothing. `openStreamingService()` is now async and fetches `/api/streaming` when the list is empty — data only, no render, so no icon requests. The assistant awaits its UI commands one at a time, in the order the model issued them, still after `applyRefresh()`.
- **The assistant claimed it had opened a service when the browser blocked the popup.** The command runs after an LLM round trip, by which time the click's user activation has usually expired, and with `noopener` `window.open` returns `null` even when it works, so its result can't reveal a block. The app now asks `navigator.userActivation.isActive`: while the gesture is live it opens the tab as before; otherwise it shows a toast with a real **Open <service>** link (`target=_blank`, `rel="noopener noreferrer"`, no referrer) that stays 10s. An empty service name no longer launches whichever service is first in the list.
- **Streaming icons went stale behind a 7-day browser cache.** Icons are now served with `Cache-Control: no-cache` and a strong ETag that is a digest of which file is served (drop-in or fetched) and its bytes, so an unchanged icon costs one 304 and a refetched or newly dropped-in one is picked up when the tile's image is requested again — even a same-size refetch written within one tick of a coarse file clock (Linux), which a size + mtime tag missed. The digest is cached per file and reused only while its size, mtime, ctime, inode and device all match and it had been unchanged for 2s before it was hashed; no `Last-Modified` is sent. Tile icon URLs now carry `?v=2`, so icons that v2.8.2 cached for 7 days under the bare URL are never reused after the upgrade; **Refresh Icons** also adds `&t=<ms>`, because within one page an unchanged image URL can be reused without asking the server. Because the cache is keyed by id, saving the streaming list now clears the fetched icon and miss marker of any service whose site (origin) changed or that was removed; a path-only change keeps the icon, and a drop-in is never touched.
- **A save or Refresh Icons wins over an icon lookup already running.** A lookup that was in flight when the list was saved or Refresh Icons was clicked wrote its result after the clear: a re-pointed service kept the old site's icon, or a 24h miss marker hid its icon for a day. Each id now has a generation that every clear bumps without waiting for the lookup; a lookup reads it before the service's URL and writes its icon or miss marker only if it is unchanged, otherwise it discards the result. A request queued behind a lookup now uses the URL saved meanwhile.
- **Icon cache writes are atomic, and parallel first requests share one fetch.** A fetched icon is written to a dot-prefixed temp file and `os.replace()`d into place, so a failed write leaves nothing behind instead of a truncated file that was then served; miss markers are written the same way. A failed write (a full disk, a temp file locked by AV or a sync client) was silent and re-ran the whole outbound lookup on every render: it is now logged with the file name and holds that service off for 5 minutes, in memory only — no miss marker, so a passing disk problem can't hide the icon for a day, and Refresh Icons retries at once. A per-service lock re-checks the cache before fetching, so tiles requested at the same moment on waitress's threads no longer each fetch the same icon.
- **A locked icon file turned a saved streaming list into a 500.** On Windows a cached icon held open (a response in flight, an AV scan, a sync client) can't be deleted, and the `PermissionError` escaped after the new list was already saved. Removing a cached icon or miss marker now logs a warning and leaves the file until the next clear; the save, Refresh Icons and a successful fetch all complete. A file left behind this way is marked stale in memory: it is never served and never counts as a miss, so a re-pointed service never shows the old site's icon (it looks the new site up instead). When that lookup commits its result (an icon of any type, or a miss) it retries the delete of every stale file for the service, which succeeds if the lock has gone by then, so an old `.png` no longer outlives the mark and outranks the new site's `.svg` after a restart (see the residual under Notes).
- **One validator for streaming reads and saves (`_normalize_service`).** A hand-edited `config.json` with a non-string name crashed `GET /api/streaming`; `enabled: "false"` was coerced to `true`; a non-object `POST` body returned a 500; a save could store an id (a de-dup suffix past 48 chars) that the next read dropped; and an id-less custom entry could take a built-in's id. Wrongly typed fields are now dropped on read and a 400 on save, explicit ids are claimed first, derived ids never take a shipped default id, and de-dup suffixes fit inside the 48-char limit.
- **Late clip metadata re-tiled a workspace the user had arranged.** v2.7.1 cancelled the pending re-layout when a panel was dragged, but every clip whose metadata arrived afterwards armed a new one and snapped the panels back. A real drag or resize now sets `wsUserArranged`, which blocks late re-tiling until the next auto-tile (the Tile button, the assistant's `bento_workspace`, or a workspace opened without a saved layout). A click that only raises a panel doesn't count.
- **A narrower grid never re-clamped bento column spans.** Only row spans were recomputed on a window resize, and nothing at all when the sidebar was toggled (that fires no window resize, and the sidebar starts collapsed at tablet width), so a narrower grid kept spans wider than itself (CSS Grid then invents implicit columns and squeezes cards into them) and a wider one never gave back the stored size. A `ResizeObserver` on the two grids now re-clamps column spans in both directions whenever a grid's width changes, whatever changed it (`reclampBentoGrid`, 150ms debounce), then row spans; a window resize listener remains only where `ResizeObserver` doesn't exist. `#main` always reserves its scrollbar gutter, so a re-clamp that changes a grid's height can't change its width and set off another. The clamp measures the grid's own columns with every tile at span 1: the resolved `gridTemplateColumns` also lists the implicit columns an oversized span creates, so clamping against it kept a 3-wide card 3 wide in a 2-column grid. Browse is also re-clamped when you return to it from another view with a folder open, because a grid hidden during the resize resolves no tracks; the theater re-renders on return. Browse cards carry `data-path` for the lookup; the tile being dragged keeps its span.
- **Toasts covered the assistant orb and took its clicks.** The toast stack and the orb share the bottom-right corner, and a toast with a link takes clicks, so clicking the orb to open or close the chat opened the streaming service instead. `placeToasts()` now moves the stack clear of the orb and the open chat panel wherever the orb has been dragged — sliding left, or above/below them in a narrow window — and follows the orb and panel as they move, show or hide. An action toast takes clicks only while shown, so a fading one lets them through.
- **Resizing a dragged (pinned) assistant panel made it jump back on reopen.** The top-left grip moves the panel's corner, but only `aiPanelSize` was saved. `aiPanelPos` now follows the resize when the panel is pinned; an orb-anchored panel stays anchored.

### Tests
- **179 → 378.** `tests/test_streaming.py` 71 → 167: the SSRF classifier across every tunnel form with public controls (NAT64 pinned as refused, including with `is_reserved` patched off), hostile-HTML timing, the fetch budget and slow-drip/truncated bodies under a fake clock, malformed response heads, unparseable redirect `Location`s (Python 3.10 emulated) and refused URLs as misses, the candidate cap keeping the standard paths, redirect re-checks through the real urllib opener chain against a fake network (letting urllib follow redirects fails 7 of them), a host that doesn't resolve asked once per lookup, 1h vs 24h misses, atomic writes and the per-service lock (parallel requests queued on it with events, not a sleep), a clear racing a lookup in flight (events only, no sleeps), a locked icon file never reused for a re-pointed service, a failed write held off in memory, hidden and unknown services never looked up, content-digest ETag revalidation (the digest's settle rule under a fake wall clock), config typing and id assignment, and the prompt's JSON array. The refreshed-icon test no longer depends on file-timestamp granularity: on Linux two same-size writes within one kernel tick got the same mtime and it failed intermittently.
- **New `tests/test_request_guard.py` (68)** covers cross-origin and cross-site writes, rebound `Host` headers, allowed local hosts (including a fully qualified hostname's short and `.local` names) and `VIDCOL_ALLOWED_HOSTS`, that no `Access-Control-Allow-Origin` is ever sent, cross-site and same-site `/api` requests refused for every method (with no outbound fetch and no file deleted), same-origin, no-header and typed-URL requests still passing, CORP on every `/api` status without fetch metadata (including a 500), and frame protection on HTML with a route's own CSP kept.
- **New `tests/test_icon_transport.py` (18)** drives the fetch layer over real sockets: a throwaway TLS server on `127.0.0.1` (random port, certificate generated per run with `cryptography`, so no key material in the repo) drips the status line, a header line, many headers, a chunk-size line or a chunk trailer, and each lookup must end within its budget; two controls fetch normally. Against a fake DNS table with every dial recorded, a name that rebinds after the check is dialled only at the checked address, the connect refuses a host unless every address is public, a percent-encoded host is refused before it resolves, and a resolver that never answers is abandoned at the deadline. A dead first address in front of a real multi-connection TLS site still finds the icon. Skipped when `cryptography` is missing (it comes with `google-genai`).
- **New `tests/test_frontend_wiring.py` (17).** A small JS tokenizer checks that every id the scripts look up at load exists in `index.html`, that every `<button id>` is wired at top level (this would have caught the lost Refresh Icons listener fixed in v2.8.2), that its allow-list isn't stale, and that every UI command the model can emit has a handler in `assistant.js`. Four behaviour tests run the real `Bento grid`, `Navigation`, `Toast Notifications` and `Streaming` sections of `app.js` under node against a fake DOM — the resize re-clamp with implicit columns, a hidden Browse grid re-clamped on return, toasts clear of the orb and panel, the icon URL never matching a v2.8.2 cache entry — plus a CSS check that only a shown action toast takes clicks. The bento tests run with and without a fake `ResizeObserver` (its `settle()` stands for a browser rendering step): a sidebar-style width change with no window event re-clamps, height-only changes don't, rebuilt tiles stay covered, and returning to Browse re-clamps once, not twice; a CSS check pins `#main`'s scrollbar gutter. The node tests skip when `node` is not on PATH.

### CI & Docs
- **CI actually runs the suite.** The `lint-and-test` matrix (ubuntu/windows/macos × Python 3.10/3.11/3.12) installs `requirements.txt` + `requirements-dev.txt` and runs `python -m pytest -q` with `VIDCOL_DATA_DIR` pointed at a fresh dir under `runner.temp`; before, it only `py_compile`d two files. "Verify server starts" really imports `server.py` and asserts `GET /api/health` is 200 through the test client — the old step built a module spec and never executed it. Steps run under bash on every OS, with 2- and 10-minute timeouts. The Flask version is read via `importlib.metadata`, since `flask.__version__` is removed in Flask 3.2.
- **The secret scan can fail.** The old step could never fail and matched variable names like `GEMINI_API_KEY`. It now scans every tracked file for secret *value* shapes — Google `AIza…`, `sk-`/`sk-proj-`/`sk-ant-` keys, GitHub `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` and `github_pat_` tokens, AWS `AKIA`/`ASIA` ids, Slack `xox[baprs]-` tokens, PEM private-key blocks — prints only `file:line` and the rule name, and fails the job on any hit. Each file is scanned byte-for-byte (ASCII, UTF-8, the text inside binaries). A byte scan can't see a key stored as UTF-16 (a Windows PowerShell 5.1 `>` redirect, a `.reg` export), so a file that starts with a UTF-16 or UTF-32 BOM is also decoded and scanned; one that doesn't decode is named in the log and treated as binary. Any other file containing NUL bytes is also scanned with the NULs removed, which covers BOM-less UTF-16/32. Compressed or encoded content (a zip, a base64 blob) is not covered.
- **README Privacy is accurate again.** It said nothing leaves your machine; since v2.8.1 the server fetches streaming icons. It now lists everything that goes online — icon fetches (what is requested, when, and how to opt out by hiding a service or dropping in your own icon), `yt-dlp` URL downloads, and the BYOK assistant, including exactly what the assistant sends to Google Gemini: the chat, a snapshot of the app's state (clip names and paths relative to their media source, playlist and theater names), the enabled streaming tile names, and what its actions return — which includes the full disk paths of your media sources when you ask it to create a folder, and search results from hidden folders — and adds a Streaming Launcher feature section and `data/service_icons/` to the project structure. It says exactly what the icon fetcher's user agent is: it names the app and its version (`VideoCollection/2.8`), not a generic browser.
- **README Security Notice documents the Host allowlist**: which names work (including a fully qualified hostname's short and `.local` names), `VIDCOL_ALLOWED_HOSTS` with an example, and that uptime monitors must use `localhost`, an IP or an allowed name. It also says other sites can neither read the app's `/api/` responses nor frame it, and that this rules out embedding the app's videos or pages elsewhere.

### Notes
- Existing venvs keep `flask-cors` installed until reinstalled. That is harmless: nothing imports it.
- Static assets changed, so `?v=` is bumped to 2.8.3.
- Tile icon URLs change once, to `/api/service-icon/<id>?v=2`, so each browser requests every enabled tile's icon from the local server once more after the upgrade. The server answers from its own cache; nothing extra goes online. Each icon's ETag also changes once (it is now a content digest), with the same one local 200 per tile.
- `#main` now always reserves its scrollbar gutter, so a view that doesn't overflow is one scrollbar narrower on the right on desktops with classic (non-overlay) scrollbars.
- Residual `[LOW]`: through an https proxy, the proxy resolves the icon host itself, so the connect-time address check can't apply to that hop; the pre-check still resolves and checks the target.
- Residual `[LOW]`: the stale mark on a cached icon a clear couldn't delete, and the 5-minute hold after a failed write, live in memory. If the app restarts before the service's next lookup (or the file is still locked when that lookup commits), a locked old icon or miss marker that was never removed or replaced is used again until the next Refresh Icons or re-point.
- A DNS failure other than "try again" still counts as a definite miss for 24h, as in v2.8.2; an offline Windows machine often reports one (11001). **Refresh Icons** retries at once.

## v2.8.2 - 2026-09-27
### Fixed
- **Settings → Refresh Icons did nothing.** The button and its `DELETE /api/service-icon/<id>` endpoint shipped, but the click handler (`refreshServiceIcons()`) was lost from `app.js` when a file-sync conflict kept the older copy. Restored verbatim from the conflict copy; `?v=` bumped so browsers that cached the handler-less 2.8.1 script pick it up.

## v2.8.1 - 2026-07-31
### Added
- **Official app icons on the streaming tiles.** The server resolves each service's icon (standard `apple-touch-icon` paths → the homepage's declared `<link rel="icon">` tags, ranked by their `sizes` attribute → `favicon.ico`), downloads it once, and caches it in `data/service_icons/auto/`. Measured result across the 11 built-ins: **10 resolve**, 8 of them at 144–256px. The size-ranked HTML parse matters — Netflix serves *nothing* at the standard paths (only a `<link>` tag), and it lifted Disney+, Peacock and YouTube well above what their bare favicons would have given.
- **Bring your own icon.** Drop a PNG named after the service id into `data/service_icons/` (e.g. `crunchyroll.png`) and it always beats the fetched copy — that's the fix for Crunchyroll (serves no discoverable icon) and Prime Video (48px, soft on a 4K display). A **Refresh Icons** button in Settings clears the fetched cache and busts the browser's 7-day image cache so a file you just dropped in shows up immediately.
- Icons live entirely in `data/` (now gitignored), fetched by *your* install for *your* use — so the public repo still ships **zero third-party brand assets**, and the app stays offline-capable after the first fetch. Nothing is hotlinked at render time.

### Security
- **SSRF guard on the icon fetcher `[HIGH]`.** The server now fetches URLs derived from user-editable service entries, so a custom service pointed at `https://192.168.1.1/` would otherwise have the server request your router from inside the LAN. Every hostname is resolved and **every** address it returns must be public — `is_private`, `is_loopback`, `is_link_local` (this is what blocks the `169.254.169.254` cloud-metadata endpoint), `is_multicast`, `is_reserved` and `is_unspecified` are all refused, IPv4 and IPv6. Redirects are handled manually precisely so each hop is re-checked rather than trusted.
- Fetches are https-only, capped at 2MB and 4 redirects with a 12s timeout, and the response content-type must be on an image allow-list — an HTML or JSON body is discarded, never cached. Cache filenames come from the already regex-validated service id, so there is no path-traversal surface.
- Failed lookups are negatively cached for 24h, so a service with no icon can't cause a fetch storm on every page load.
- Residual `[LOW]`: DNS rebinding between the resolve check and the connect. Closing it fully means pinning the resolved IP and connecting with an explicit `Host` header — not worth the machinery for a LAN-guarded local app, but noted. *(Closed in v2.8.3: the connect now dials only the addresses the check approved.)*

### Fixed
- Tiles render text-only when no icon exists (the `<img>` removes itself on error), so a missing logo can never leave a broken-image box. Verified: Crunchyroll degraded cleanly before a drop-in was supplied.

## v2.8.0 - 2026-07-31
### Added
- **Streaming view — launcher tiles for Netflix, Max, Disney+, Prime Video, Hulu, Apple TV+, Peacock, Paramount+, YouTube, Crunchyroll and Twitch.** A fourth top-level view (sidebar + mobile tab bar) that opens a service in a new tab. Tiles are brand-accent glass with the service name in the app's type scale — deliberately **no logo assets**, so the app stays offline-capable (nothing hotlinked), ships no third-party marks in a public repo, and matches the existing aesthetic. Everything is configurable in **Settings › Streaming**: hide any service, reorder with ↑/↓, re-point a URL (send Netflix to a profile, Max to a hub), or add your own. Custom services get a stable accent derived from their name so they don't all render identical cyan.
- **`open_streaming_service` assistant tool.** "Open Netflix", "put on Crunchyroll" launch the service. Matching is exact name → id → partial name → hostname, so "disney" finds Disney+. The system prompt carries the *enabled* service names, so the assistant recommends only what you actually have configured, and is told plainly that these services can't be played inside the app so it never offers to. `switch_view` gained `streaming`.

### Security
- **URL validation is server-side, at a single write path.** `POST /api/streaming` replaces the whole list, so add / edit / reorder / hide all pass through one validator: **https only**, no embedded credentials, no control characters, 2048-char cap, max 100 services. A `javascript:` or `data:` URL here would be script execution in the app's own origin, so the browser-side check is deliberately *not* the only gate. The whole payload is rejected on any bad entry rather than partially saved. `_streaming_services()` (the read path) instead drops invalid entries silently, so a hand-edited `config.json` can never take the app down.
- **Accent colours are validated to six-digit hex.** They land in an inline CSS custom property, where an arbitrary string is a CSS-injection vector.
- **Every tile is an `<a rel="noopener noreferrer" referrerpolicy="no-referrer">`.** Without `noopener` the opened page receives `window.opener` and can navigate this app elsewhere (reverse tabnabbing). A real anchor also keeps middle-click, Ctrl-click and keyboard activation working.

### Notes
- **Netflix, Max and Disney+ cannot be embedded, and this is not a limitation that can be engineered around.** Measured: Netflix returns `X-Frame-Options: DENY`, Max returns `frame-ancestors 'none'` — both enforced by the browser, not the page. Independently, their playback runs through EME/Widevine, which binds licences to a verified player on an authorised origin, so even a frame that *loaded* would get no key. Deliberately circumventing that is DMCA §1201 territory. Hence launcher tiles, not embeds. YouTube, Vimeo and Twitch **do** publish embed endpoints (verified: no framing headers) if in-app embedding is ever wanted — that would be a separate feature with a `frame-src` CSP allowlist.

## v2.7.1 - 2026-07-31
### Added
- **The assistant panel is draggable, not just the orb — and the orb travels with it.** Grab it anywhere on its chrome — header, notice strip, padding — and both move together by the same amount, keeping their spacing, so the button is never left stranded across the screen. Both positions persist per browser. The resize grip, the input, the buttons and the message list are excluded, so typing, sending and selecting text still work. A dragged panel stays where you put it instead of re-anchoring to the orb; double-clicking the orb clears both positions and restores the default corner.
- **Layout requests understand which surface you're looking at.** Asking for a bento while the workspace is open now re-arranges the *workspace panels* (new `bento_workspace` tool) instead of silently restyling the theater grid you can't see. `workspaceOpen` rides in the assistant context so the model can tell the two apart. Verified live: same sentence routes to `bento_workspace` with the workspace open and `set_tile_size` with it closed.

### Fixed
- **Workspace bento laid some portrait clips out as 16:9 with black bars.** Panels for un-prefetched clips render with `preload="none"`, so `videoWidth`/`videoHeight` are still 0 when the layout runs and the code fell back to 16:9 — which is why prefetched clips looked right and the rest didn't. Those panels are now nudged to `preload="metadata"` and the layout re-runs once their real dimensions arrive (debounced). Verified live: late panels corrected themselves from 1.78 to 0.56 automatically. Any manual drag or resize cancels the pending re-layout, so it can never overwrite an arrangement you made yourself.

## v2.7.0 - 2026-07-31
### Added
- **The assistant can design bento layouts.** New `set_tile_size` tool takes a *list*, so a whole look is composed in one call — e.g. "organize this into a Pinterest-style bento with clip 1 as the hero" produces one hero tile, a couple of double-wide tiles for rhythm, and the rest normal. Sizes are relative (`small` = normal, `medium` = 2x, `large`/`hero` = 3x, `full` = whole row) and always resolve to the whole-tile multiples the grid needs (v2.6.1), so an AI-composed layout can't strand dead space.
- **The assistant can create folders.** New `create_folder` tool. If you don't say where, it does **not** guess — it returns the available locations and asks ("Where would you like to create the *Nature* folder?"), then creates it and registers it as a source. Chains with `download`, so "make a folder called X and download this link into it" is one conversation.

### Changed
- **Default model is now `gemini-3.6-flash`** (was the `gemini-flash-latest` alias). This assistant is a multi-step tool-caller and 3.6-flash is substantially stronger there — Terminal-Bench 2.1 78.0 vs 54 for the lite tier — while using ~17% fewer output tokens per task. Override per install via `aiAssistant.model`; set it back to `gemini-flash-latest` to auto-track future releases instead of pinning.

### Fixed
- **`role="tool"` is rejected by newer models.** The function-calling loop returned tool results as `role="tool"`, which `gemini-3.6-flash` refuses with a 400 (`Role 'tool' is not supported`). Results now go back as `role="user"`, the documented shape, which works across model versions. Without this the assistant would have failed on *every* tool call after the model switch.
- **UI commands ran before the data refresh.** A turn like "switch to the Chill playlist and open it in the workspace" returns both a data change and `open_workspace`; the command ran first, so the workspace opened on the *previous* playlist's clips. `applyRefresh()` now runs before the queued UI commands.

## v2.6.3 - 2026-07-30
### Fixed
- **Bento layout dumped most clips into one tiny row.** The row split was count-based: it closed a row once its aspect sum passed `total / R`, but the guard `rows.length < R - 1` meant the final row could never close — so it absorbed *every* remaining clip. The result was a few normal-sized panels on top and a strip of ultra-small ones underneath. Rows are now built by **target height** (the standard justified-gallery approach): clips are added to a row until justifying it to the canvas width would drop it below the target, then the row closes, so no row can absorb the remainder. The target height itself is binary-searched for the tallest value whose stack still fits the canvas. With 12 mixed portrait/landscape/square clips the split is now 6 + 6 with a tallest-to-shortest row ratio of 1.16 (was one normal row plus a tiny strip), and every panel's aspect is still exact. An under-full final row is capped at the target height so it can't balloon.

## v2.6.2 - 2026-07-30
### Changed
- **Workspace layout button is now a bento layout** (tooltip: "Bento Layout"). It used to build a uniform `cols x rows` grid and shrink each clip to fit *inside* its slot, then centre it — so a portrait clip sitting in a landscape-shaped slot left large dead margins on both sides. `autoTileLayout()` now lays panels out in **justified rows**: every panel keeps its exact aspect ratio and each row is scaled so the row spans the canvas width, with panels edge to edge. The row count is chosen by trying every value and keeping the one whose natural height lands closest to filling the canvas; rows are balanced by aspect sum so they come out at similar heights. Measured on a mixed portrait/landscape workspace: 75% of the canvas covered vs ~57% for the old slot-fitting grid, with every panel's aspect exact. Panels stay absolutely positioned, so they remain freely draggable, resizable and overlappable afterwards — this only changes where the button puts them.

## v2.6.1 - 2026-07-30
### Fixed
- **Resizing a theater tile could strand permanent dead space beside it.** Tiles can only be placed where they *fit* — `grid-auto-flow: dense` backfills holes, but a leftover strip narrower than one tile can never be filled by anything, so it stayed empty. Resizing now snaps to **whole-tile multiples** of the current default span (1×, 2×, 3×… a normal tile), which guarantees the space beside an enlarged tile is an exact number of tiles and the neighbours re-pack into it. Measured on a mixed portrait/landscape theater: the reachable widths now cover 79–86% of the grid, and the widths that produced 68–72% are no longer reachable. Sizes saved before this rule (or under a different clip count) snap to the nearest valid width on render, so existing tiles heal themselves. Browse cards were already whole-card steps and are unchanged.

## v2.6.0 - 2026-07-30
### Added
- **Resize tiles by dragging**: grab the `◢` handle in the corner of a theater tile or a browse card and drag to change its width. Resizing is **aspect-locked** — you set the width in whole grid columns and the height follows the clip's true aspect ratio, so tiles stay perfectly aligned and never letterbox or crop. **Enlarging one tile never resizes another**: column tracks are fixed, so the others keep their exact size (they only re-flow position as the grid re-packs). Theater tiles span 2–12 columns; browse cards resize in whole-card steps (1–3 cards wide). Sizes persist per view — theater sizes save to `theater.json` and travel with playlists, like loops and clip order; browse sizes save per folder in `folder_layouts.json`. Desktop only.
- `POST /api/theater/size {path, cols}` — set a theater clip's column span (clamped 2–12; returns through `_theater_json()` so in-app rename labels stay applied).

### Changed
- The theater grid is now a fixed 12 columns, and its old inline per-clip-count column override is gone. That override made column *width* depend on how many clips you had, which meant changing anything rescaled everything — incompatible with independent resizing. The count-based density survives as the **default span** (12/6/4/3 for 1 / ≤4 / ≤9 / 10+ clips), which is pixel-identical to the old 1/2/3/4-column layout because 12 divides evenly by all of them. Adding or removing clips still re-tightens tiles you haven't resized; a tile you have resized keeps your size.
- The browse grid definition is deliberately **unchanged** — a card's default span of 1 is exactly today's card, so the layout is a no-op by construction at every breakpoint.

### Fixed
- Folder layout saves now **merge** instead of replacing, on both the server (`POST /api/folder-layouts/<key>`) and in the client-side cache the grid renders from. Previously a clip's popup window geometry and its tile size destroyed each other in whichever order they were written.

## v2.5.6 - 2026-07-30
### Fixed
- **A source folder holding videos directly was invisible**: the app assumed a media root contains *subfolders*, and only surfaced a root's own videos when the source carried a `collection` flag — which just `create_collection()` ever set. So a folder added via **Settings → Add Source** that holds loose videos produced zero sidebar entries and looked like the add had silently failed. "Flat" is now detected from the filesystem at read time (`_source_folder_entries()`), so sources already saved without the flag start working with no re-adding. A root with both loose videos and subfolders now exposes **both**.
- **Settings always reported `0 folders, 0 videos` for flat sources and collections**: `/api/sources` counted only subdirectories and ignored the `collection` flag entirely, so even a working collection displayed 0/0. Counts are now derived from the same helper that builds the sidebar, so the two can't disagree.
- **Flat roots are now fully browseable**: `/api/videos/<root name>` resolves to the root (with and without a `?source=` index, so the AI assistant's `list_videos` works too), and `_resolve_folder_path()` falls back to matching a root by name — after subfolder matches, so a real subfolder of the same name still wins.
- `[LOW]` **Path-resolution hardening**: `_resolve_video_path()` stripped the leading path segment for *any* collection source, so a request like `SomeOtherFolder/clip.mp4` could resolve to a same-named file in an unrelated collection root. The strip now requires the segment to name that root. Covered by a regression test.

### Changed
- Settings → Add Source row: the path input and **Browse** button are pinned to the same `--h-md` (34px) control-height token with `align-items: stretch`, so their top and bottom edges line up exactly instead of drifting with font metrics. All four controls in that block are now the same height. Hint copy updated to say loose-video folders are supported.

## v2.5.5 - 2026-07-15
### Fixed
- **Removing a theater clip rebuilt the whole grid**: the remove handler called `renderTheater()`, re-creating every `<video>` so all clips re-fetched their streams (the "reload"). Same class of bug as the old drag-to-swap rebuild, fixed the same way — `removeTheaterClip()` fades the tile out (opacity/transform only, so no reflow), then FLIP-glides the survivors into their new spots. Verified: surviving cells and their `<video>` elements are the **same DOM nodes** afterwards, so nothing reloads. Removing the last clip still renders the empty state; a failed delete resyncs via `loadTheater()`.
- **Custom labels reverted on every theater mutation**: only `GET /api/theater` applied clip labels. The add / remove / reorder / loop / layout routes and playlist-load returned `theater.json` raw — and the frontend adopts those responses into `state.theaterClips` — so renaming a clip and then removing *any* clip silently reverted names to filenames (renaming only writes `clip_names.json`; `theater.json` keeps the name from when the clip was added). Every clip-returning response now goes through one `_theater_json()` choke point. The remove handler also splices state locally instead of adopting the response wholesale. 6 pytest added (74 total).

## v2.5.4 - 2026-07-15
### Added
- **AI: bulk add to the theater** — "add all of these to my theater" now adds every video in the current folder. `add_to_theater` accepts `'all'`/`'everything'` (the tool description advertises it), dedupes against clips already present, and reports `count`/`skipped`. New `_srv_add_many_to_theater()` does one load+save regardless of clip count instead of rewriting `theater.json` per clip.
- **AI knows your custom theater name** — `theaterName` now rides in the assistant context and the system prompt ("This user calls the theater by their custom name"), so your own word for it maps to the theater tools and is used in replies. Falls back to "Theater" when unset.

### Fixed
- **AI: `add_to_theater` silently added only the FIRST match** — it resolved `'all'` to every video but then did `matches[0]`, discarding the rest (its sibling `remove_from_theater` always looped correctly). Now adds every match.
- **AI search was blind to in-app labels** — `search_videos` globbed the filesystem and matched filename stems only, so a renamed clip couldn't be found by its label. It now matches the label **or** the original filename (find it either way) and reports the current label as the name.
- **Popup player stopped at the end instead of looping** — the popup `<video>` was the only player missing the `loop` attribute (theater tiles, workspace panels and hover previews all had it). Clicking a clip anywhere (browse grid or theater tile — both route through `playVideo()`) now loops back to the start when the clip has no A-B loop set. Safe with A-B loops: `setupVideoLoop`'s handler snaps back into the region if playback drifts before `loopStart`.

## v2.5.3 - 2026-07-13
### Added
- **Rename clips (in-app display labels)**: a pencil action on browse cards and theater tiles turns the clip's name into an inline field (Enter/blur saves, Esc cancels, empty reverts to the filename). Labels are stored in `data/clip_names.json` keyed by the clip's path and applied server-side in `/api/videos`, `/api/theater`, and `/api/playlists` — so the same label shows everywhere the clip appears (browse, theater, workspace title, popup, AI context). New endpoint `POST /api/clip-name` (traversal-safe; validates the path with `_resolve_video_path`; sanitizes the label; caps length at 200). **The file on disk is never renamed** — this is a label overlay, not a filesystem rename. 11 pytest added.

## v2.5.2 - 2026-07-13
### Fixed
- **Workspace stacking**: clicking (or resizing) a panel no longer flattens every other panel's z-index. The old two-level scheme (clicked panel `10`, everyone else `1`) meant all inactive panels tied at `1` and reverted to DOM/build order — so clicking a far-left panel could drop a far-right panel you'd deliberately placed on top *behind* its neighbor. Replaced with a monotonic "bring to front" counter (`topZ`): clicking a panel raises only that panel, and every other panel keeps the stack you arranged. Grabbing a resize corner now also brings its panel forward. Panels still initialize in clip order; stacking order is not persisted across reloads.

## v2.5.1 - 2026-07-10
### Added
- **Drag-to-swap theater tiles**: grab a clip by its video area and drop it on another to trade places — curate which clips sit at the top of the viewport without free-floating overlap (they stay snapped to the bento grid). Tiles **glide** into their new spots with a FLIP animation — the grid is *not* rebuilt, so videos never reload/flicker. A 5px threshold keeps plain click (open popup) and hover-preview intact; controls/loop inputs are excluded from the grab. Order persists via `POST /api/theater/reorder` and auto-saves to the loaded playlist. Desktop/mouse for now.

## v2.5.0 - 2026-07-10
### Added
- **Bento grid** 🍱: browse and Theater grids now honor each clip's true aspect ratio — portrait (9:16) clips render as tall tiles and landscape tiles tetris-fill around them (`grid-auto-flow: dense` + per-card row spans). Works with `content-visibility: auto` (spans are computed arithmetically and self-correct on reveal via `contentvisibilityautostatechange`).
- **Aspect-aware popup player**: the popup sizes itself to the video's aspect on open and snaps to it after a free resize — black bars can no longer appear. Portrait clips open as tall windows.

### Fixed
- Cached thumbnails (week-long Cache-Control) could complete before the `load` listener attached — the already-complete case is now handled, so aspects apply on warm caches too.

## v2.4.3 - 2026-07-10
### Changed
- Folder toolbar decluttered: Play/Pause/Unmute/Mute All are now icon-only squares (tooltips carry the labels) and "Download URL" is just "Download" — the breadcrumb gets its breathing room back instead of being clipped by the button row. Mobile overflow menu unchanged (it has its own labels).

## v2.4.2 - 2026-07-10
### Fixed
- Stale breadcrumb: switching to Theater/Playlists no longer keeps the previous folder's "Library > folder" crumb in the topbar — the breadcrumb (and mobile folder chip) now sync with the active view via a single `renderBreadcrumb()` helper. Switching back to browse with a folder still open restores its crumb.

## v2.4.1 - 2026-07-10
### Added
- **Hover preview in the Theater**: mousing over a clip plays it muted, exactly like the browse grid — and if the clip has a loop set, the preview jumps into and plays the loop region. Mouse-leave pauses and rewinds to the loop start (or 2s for un-looped clips). Hover never interferes with Play All: clips that are already playing are left untouched.

## v2.4.0 - 2026-07-10
### Added
- **Draggable AI orb + movable/resizable chat panel**: drag the assistant orb anywhere on screen (5px click/drag threshold, clamped to the viewport); the chat panel anchors to the orb and auto-flips above/below and left/right so it always opens fully on-screen. Top-left resize grip on the panel (min 300×280, up to ~90% of the viewport, bottom-right corner pinned). Orb position and panel size persist per-browser in localStorage; double-click the orb to snap back to the default bottom-right corner. Defaults unchanged.

## v2.3.3 - 2026-07-10
### Fixed
- Collapsed sidebar rail alignment: header stacks logo above the toggle (they were crammed side-by-side in 56px), and all rail controls (toggle, nav, settings, shutdown) share a uniform 40px footprint with 18px icons on one centerline.

## v2.3.2 - 2026-07-10
### Fixed
- Cache-busting `?v=` query on styles.css / assistant.css / app.js / assistant.js so frontend updates apply on a normal refresh instead of being pinned by browser heuristic caching. Bump the version in index.html whenever static assets change.

## v2.3.1 - 2026-07-10
### Fixed
- Escape now closes only the topmost visible overlay (single z-order dispatcher) instead of every open layer at once — e.g. folder picker over Settings unwinds one layer per press. Save-playlist, URL, and download-to-folder modals also gained Escape-to-close.

## v2.3.0 - 2026-07-10
### Added
- **Mobile layer**: bottom tab bar (Browse / Theater / Playlists / Settings) with safe-area support, slide-up folder sheet, toolbar overflow menu, and tap-to-expand search at ≤640px; tablets (641–1024px) start with the collapsed sidebar rail; touch devices get always-visible card actions. Workspace mode stays desktop-only.
- **Design tokens**: spacing scale `--space-1..6`, three control heights `--h-sm/md/lg` (28/34/40px), 5-size type scale with tabular numerals; `:focus-visible` rings and `prefers-reduced-motion` support.
- Sticky glass topbar (backdrop blur); `#main` is now the single scroll container with per-view scroll memory.

### Changed
- **Browse grid is dramatically lighter**: cards render lazy `<img>` thumbnails via `/api/thumbnail/` and a preview `<video>` is created only on hover (or pinned by Play All), then torn down — replaces one streaming `<video>` per card (a 100-video folder now costs a few JPEG fetches instead of ~100 open streams).
- Thumbnail responses are cacheable: `Cache-Control: public, max-age=604800` + conditional ETag (304 revalidation); placeholder gets `max-age=300`; partial thumbnails are deleted on ffmpeg failure so broken images can't get cached.
- Empty states recomposed; glow effects now appear only on hover/active/focus states.

### Removed
- Unused lucide CDN stylesheet — the app loads fully offline again.

### Fixed
- QUICK_REFERENCE z-index map corrected (modal overlays are 100/110, not 400) and expanded with the new mobile layers.
- AI assistant `play_all` now pins the lazy grid previews before playing (parity with the Play All button).
- Long folder names ellipsize on folder cards instead of overflowing; horizontal overflow clipped on the scroll container.
- Scroll position resets when entering a folder; cross-view scroll positions are remembered.

## v2.2.1 - 2026-06-22
### Changed
- Default AI model → `gemini-flash-latest` (alias that auto-tracks Google's newest flash model, so the assistant won't break when an older model is retired). Override per-install via `aiAssistant.model`.
### Fixed
- Silenced the benign `google_genai.types` WARNING about non-text `thought_signature` parts (logged whenever `response.text` is read on a thinking-model reply). Errors still surface.

## v2.2.0 - 2026-06-22
### Added
- **AI Assistant (Gemini, BYOK)**: floating-orb glass chat panel to control the app in natural language — set/clear loops, save/load/rename playlists, add/remove clips, download URLs into folders or the theater, open the workspace, switch views, search, and answer library questions.
- Backend agent loop (`ai_agent.py`) using Google Gemini function-calling. API key stays server-side: `GEMINI_API_KEY` env var first, then git-ignored `data/config.json`. End users enter their own key in **Settings → AI Assistant** (BYOK).
- New endpoints: `GET/POST /api/ai/config` (status only — key never returned) and `POST /api/agent`.
- Context-aware references resolved per request and re-validated server-side: "the third clip", names, "all", "this" (the clip open in the player), and "save this playlist" (the currently-loaded playlist).
- Frontend: `static/assistant.js` + `static/assistant.css`; `google-genai` added to requirements (optional import).

### Notes
- Chat text and library names (folder/clip titles) are sent to Google Gemini (one-line notice shown in the panel). No destructive deletes via chat.

## v2.1.0 - 2026-02-21
### Added
- **Video Prefetch Cache**: Background-fetches videos into memory (Blob URLs) while user browses folders or Theater. Workspace opens instantly when all videos are cached. Memory freed automatically on workspace close.
- Dual-path workspace loading: instant play for cached videos, staggered loading fallback for uncached

### Removed
- VLC workspace integration (shelved). WebView2 "airspace problem" makes it impossible to overlay VLC Direct3D windows on top of WebView2's GPU-composited surface. `vlc_manager.py` kept in repo for potential future use.
- `python-vlc` removed from requirements.txt
- VLC detection removed from install.bat
- DesktopApi js_api bridge removed from desktop.py (simplified to plain launcher)

### Changed
- desktop.py simplified to minimal pywebview launcher (no VLC bridge)
- All VLC dual-path branches removed from app.js (pure HTML5 video)

## v2.0.0 - 2026-02-20
### Added
- Custom Collections feature
- Desktop app via pywebview (start_desktop.bat)
- VLC workspace integration attempt (later reverted in v2.1.0)

## v1.0.0 - Initial Release
### Features
- Folder browsing with multi-source media paths
- Video grid with hover preview
- Popup video player with spacebar play/pause
- "My Theater" theater with per-clip A-B loop controls
- Workspace mode: fullscreen draggable/resizable panels
- Playlist save/load with layout persistence
- Settings UI for media sources and branding
- Cross-platform: Windows, Mac, Linux
- Portable: install scripts auto-install dependencies
