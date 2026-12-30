# 🎬 Video Collection

A self-hosted, zero-build web media center for browsing, playing, and managing personal video collections — now with a natural-language **AI assistant** and a **bento-style adaptive grid**. Cyberpunk-themed, with a fullscreen workspace for multi-video layouts and a mobile-friendly layout.

**Free. Private. No cloud. No accounts. No tracking.** *(The AI assistant is optional, bring-your-own-key, and stays off until you add a key. Everything that can reach the internet, and when, is listed under [Privacy](#-privacy).)*

## ✨ Features

### 🤖 AI Assistant (optional · bring-your-own-key)
- **Control the app by chatting** — e.g. *"loop the third clip from 1:20 to 1:45"*, *"save this as chill mix"*, *"download this link into my Nature folder"*, *"play everything"*, *"open the workspace"*, *"how many videos are in X?"*
- **Powered by Google Gemini** function-calling — the model can only invoke a fixed, allow-listed set of actions (loops, playlists, downloads, theater/playback, search, read-only questions). **No destructive deletes via chat.**
- **Bring your own key (BYOK)** — the API key stays server-side (a `GEMINI_API_KEY` env var, or a git-ignored config file); each user pastes their own in **Settings → AI Assistant**. The key is never returned by the API.
- **Context-aware** — resolves *"the third clip"*, clip names, *"all"*, *"this"* (the clip you have open), and *"save this playlist"* (the one currently loaded); every reference is re-validated server-side.
- **Floating glass chat orb** — drag it anywhere on screen, resize the panel, double-click to reset. Reachable from every view.

### 📁 Browse & Play
- **Folder-based navigation** — browse your library organized by folders
- **Bento grid** — tiles honor each clip's true aspect ratio: portrait (9:16) clips render as tall tiles and landscape tiles tetris-fill the gaps around them (dense masonry) — no black bars, no wasted space
- **Hover preview** — tiles auto-play muted on hover. Cards render as lazy thumbnails and only spin up a live `<video>` on hover, so a 100-video folder costs a few JPEG fetches instead of 100 open streams
- **Aspect-aware popup player** — click a clip to watch in a draggable, resizable window that sizes itself to the video (portrait opens tall; resizing keeps the video's shape, so it's never letterboxed). Make it as big as you like, past the screen too: drag the corner or use **−/+**, and scroll around
- **Download from a URL** — paste a YouTube / TikTok / X / direct link and download it straight into a folder or the theater (via `yt-dlp`, transcoded to browser-friendly H.264/AAC)
- **Import & organize** — import local files into folders, create new collections, hide folders, and search instantly
- **Multi-source** — add multiple video directories from Settings

### 🎭 Theater Mode
- **Adaptive bento grid** — the same aspect-honest, gap-filled layout as Browse
- **Drag to reorder** — grab a tile and drop it on another to swap places; tiles **glide** into position (snapped to the grid, never overlapping) so you can curate what sits at the top of your view
- **Loop-aware hover previews** — hover a clip to preview it muted; if it has a loop set, the preview plays the loop region
- **Per-clip loop controls** — custom loop start/end times (m:ss format)
- **Play All / Pause All / Mute All** — global controls
- **Add clips from anywhere** — browse view → add to theater

### 🖥️ Workspace Mode
- **Fullscreen multi-panel layout** — drag and resize video panels freely
- **4-corner resize handles** — panels keep the clip's shape at any size; hold `Shift` for a free shape
- **Save/restore layouts** — panel positions persist across sessions
- **Auto-tile** — intelligent default layout if no saved positions
- **Video prefetch cache** — background-loads folders up to 1 GB for instant workspace playback (bigger ones stream)

### 📋 Playlists
- **Save/load named playlists** — organize different video collections
- **Layout persistence** — workspace layouts save with playlists
- **Quick load** — one click to swap your entire theater setup

### 📺 Streaming Launcher
- **One-click tiles** — Netflix, Max, Disney+, Prime Video, Hulu, YouTube and more, each opening in its own tab (nothing is embedded — the DRM services block playback inside other apps)
- **Make it yours** — add any https service, rename, reorder or hide tiles in **Settings → Streaming**
- **Icons fetched once, then served locally** — see [Privacy](#-privacy) for exactly what is fetched

### 📱 Mobile & Responsive
- **Phone layout** — bottom tab bar, slide-up folder sheet, tap-to-expand search, and a toolbar overflow menu
- **Tablet** — starts with the collapsed sidebar rail
- **Any screen** — the grid reflows to fit; workspace mode is desktop-only

### ⚙️ Fully Customizable
- **Name your app** — personalize the site name and theater name
- **Multi-source management** — add/remove video directories from the UI
- **Exclude / hide folders** — keep specific folders out of browsing
- **Desktop mode** — optional native window via pywebview

## 🚀 Quick Start

### Windows
```bash
git clone https://github.com/rikachu225/video-collection.git
cd video-collection
install.bat
start.bat
```

### Linux / macOS
```bash
git clone https://github.com/rikachu225/video-collection.git
cd video-collection
chmod +x install.sh start.sh
./install.sh
./start.sh
```

The install script will:
1. Install Python if missing (via winget/brew/apt)
2. Create a virtual environment
3. Install dependencies
4. Ask you to personalize your site name and theater name
5. Generate your config

Then open **http://localhost:7777** and add your video folders in Settings.

**Optional — enable the AI assistant:** grab a free [Google Gemini API key](https://aistudio.google.com/apikey), then either set a `GEMINI_API_KEY` environment variable before launching, or paste the key into **Settings → AI Assistant**. The assistant stays disabled until a key is present.

## 📋 Requirements

- **Python 3.11+**
- **ffmpeg** (optional, for thumbnail generation and codec remuxing)
- **yt-dlp** (optional, for URL downloads — installed by default)
- **google-genai + a Google Gemini API key** (optional, only for the AI assistant)
- No Node.js. No npm. No build step. No external JS libraries.

## 🏗️ Tech Stack

| Layer | Tech |
|-------|------|
| Backend | Python 3 + Flask + Waitress (production WSGI) |
| Frontend | Vanilla HTML/CSS/JS (zero dependencies, no build) |
| AI | Google Gemini via the `google-genai` SDK (optional, BYOK) |
| Data | JSON files (config, playlists, theater state, layouts) |
| Streaming | HTTP Range Requests (1MB chunks, full seeking support) |
| Downloads | yt-dlp (optional) |
| Desktop | pywebview (optional native window mode) |

## 📁 Project Structure

```
video-collection/
├── server.py              ← Flask backend (API routes + video streaming)
├── ai_agent.py            ← AI assistant: tool schema + Gemini function-calling loop
├── static/
│   ├── index.html         ← Single-page app shell
│   ├── app.js             ← Core frontend logic (browse, theater, workspace, popup)
│   ├── assistant.js       ← AI chat orb + panel
│   ├── styles.css         ← Cyberpunk dark theme
│   ├── assistant.css      ← AI orb + glass panel styles
│   └── favicon.svg        ← Cyan-purple gradient play icon
├── data/
│   ├── config.example.json ← Example config (copy to config.json)
│   ├── config.json        ← Your media paths + BYOK key (git-ignored, auto-generated)
│   ├── theater.json       ← Current theater state (auto-generated)
│   ├── playlists.json     ← Saved playlists (auto-generated)
│   ├── folder_layouts.json ← Popup player positions (auto-generated)
│   └── service_icons/     ← Streaming tile icons: your drop-ins + fetched cache in auto/ (git-ignored)
├── tests/                 ← pytest suite (backend + AI agent)
├── install.bat / .sh      ← One-click setup
├── start.bat / .sh        ← Launch server
├── desktop.py             ← Optional native window mode
└── requirements.txt       ← Python dependencies
```

## 🎨 Design

- **Cyberpunk aesthetic** — dark theme, cyan/purple accents, glass effects, subtle glow
- **Apple-inspired UX** — precision, minimalism, smooth interactions
- **Bento layout** — aspect-honest, gap-filled grids that adapt to portrait and landscape
- **4K optimized** — designed for high-DPI displays, with a mobile-friendly responsive layout

## ⌨️ Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Space` | Play/pause video (popup or all workspace videos) |
| `Esc` | Close popup / exit workspace / close settings |

## 🔒 Privacy

- **Local-first** — your videos, playlists and settings stay on your machine (the optional AI assistant is the only thing that sends anything about your library out; see below)
- **No analytics** — zero tracking, zero telemetry
- **No accounts** — no login, no cloud sync
- **Your data stays yours** — config and playlists are plain JSON files on disk

**What does go online (honest disclosure).** The app reaches the internet for three features only, and only when you use them:

- **Streaming tile icons** — when the Streaming tiles are drawn (opening the **Streaming** view, or saving a change in **Settings → Streaming**), the server fetches each *enabled* service's icon it doesn't have yet from that service's website: the homepage (only to find the icon it declares, sometimes on the service's CDN) and standard paths like `/apple-touch-icon.png` and `/favicon.ico`. Plain HTTPS `GET`s whose user agent names the app and its version (`Mozilla/5.0 (compatible; VideoCollection/2.8; +local)`), so the site can tell the request comes from Video Collection — no cookies, no referrer, nothing about you or your library; the site sees your IP address, as with any web request. Icons are cached in `data/service_icons/auto/` and served locally from then on, so your browser never contacts those sites to draw a tile (no hotlinking). A failed lookup is retried at most once a day — after an hour if it timed out (a slow site, or a DNS server that answered "try again" or not at all), and after 5 minutes if the icon couldn't be saved to disk; other network errors, including the DNS failure an offline Windows PC reports, count as a miss for the day; **Settings → Refresh Icons** re-fetches on demand. **To opt out:** hide the services you don't use (the server refuses to look up a hidden service; an icon it cached before you hid one stays on disk and is still served locally), or drop your own image in as `data/service_icons/<service-id>.png` — it always wins and that site is never contacted. Built-in ids: `netflix`, `max`, `disneyplus`, `primevideo`, `hulu`, `appletv`, `peacock`, `paramount`, `youtube`, `crunchyroll`, `twitch`; a custom service's id is its name in lowercase-with-dashes.
- **URL downloads** — pasting a link downloads the video from that site via `yt-dlp`.
- **AI assistant** — **optional and disabled** until you add your own Gemini key. When you *do* use it, each message you send goes to **Google Gemini** together with what the assistant needs to act on it — only while chatting:
  - **the conversation** — your new message plus up to 10 earlier messages of this chat (yours and its replies);
  - **a snapshot of the app** — your theater name; the open view and folder; the clips in your theater and the videos in the open folder — display names, file names, folder names and paths relative to their media source (e.g. `Nature/sunset.mp4`), plus the theater clips' loop points and tile sizes; the clip you have open; the names of your playlists and of the one loaded;
  - **your streaming tile names** — the enabled ones, including services you added (names only, not their web addresses);
  - **what its actions return** — for example every folder name with its video count, the names and folders of up to 25 videos matching a search anywhere under your media sources (hidden and excluded folders included), playlist and clip names, counts and error messages — and, when you ask it to create a folder, the names and **full disk paths** of your media sources and the path of the folder it made (a path inside your user folder contains your account name).

  Video files and thumbnails are never uploaded. Leave the assistant unconfigured to keep all of this on your machine.

## 🛡️ Security Notice

**This app is designed for local network use only.**

The built-in LAN guard rejects any request originating from a non-private IP — only loopback, RFC-1918 ranges (`10.x`, `172.16-31.x`, `192.168.x`) and IPv6 unique-local addresses can reach the API. That keeps casual misconfiguration safe.

It also stops web pages you visit from using your browser to reach the app:

- **Host names are allow-listed** (DNS-rebinding protection). Open the app as `localhost`, by IP address (loopback or LAN), or by this computer's own name (`<hostname>`, `<hostname>.local`, its FQDN — and if the hostname is fully qualified, such as `media-box.example.lan`, also `media-box` and `media-box.local`). Any other name — a router DNS alias, a hosts-file entry, `host.docker.internal` — gets `403 Unrecognised Host header` until you list it in `VIDCOL_ALLOWED_HOSTS` (comma-separated names, no port) and restart:

  ```bash
  # Linux / macOS
  VIDCOL_ALLOWED_HOSTS=media.lan,nas.home ./start.sh

  # Windows (cmd): set it in the same window, then launch
  set VIDCOL_ALLOWED_HOSTS=media.lan,nas.home
  start.bat
  ```
- **Other sites can't write to it**: a `POST`/`PUT`/`PATCH`/`DELETE` from a page on another origin is refused (`403`). Scripts and tools that send no browser headers (curl, monitors) are left to the IP check.
- **Other sites can't read from it or frame it**: every `/api/` response is marked same-origin only (`Cross-Origin-Resource-Policy`), so another site's `<img>`/`<video>` pointed at the app fails whatever the answer and can't tell which videos or services exist, and the app's pages refuse to load inside another site's frame. When you open the app over https or loopback (`localhost`, `127.0.0.1`), browsers also label every request with its source, and other sites' requests to `/api/` are refused outright; browsers don't send that label to a plain-http LAN address, so there such a request still reaches the app, but the browser won't hand the answer to the other site. One consequence: another page — a Home Assistant dashboard card, say — can't embed the app's videos or pages. Open the app directly instead.

For your own safety, please:

- **Do NOT** port-forward port `7777` on your router
- **Do NOT** expose it via a public domain, reverse proxy, or VPN passthrough to untrusted networks
- **Do NOT** run this on a machine with a public IP

The app assumes every device on your LAN is trusted. If you share Wi-Fi with people you wouldn't hand the keys to, treat the API as openly accessible to them. Your router and firewall are the real perimeter — keep them that way.

Health probe: `GET /api/health` returns source availability + a UTC timestamp for uptime monitoring. Point the monitor at `localhost`, an IP address (e.g. `http://192.168.1.5:7777/api/health`) or this computer's name; a monitor that uses any other name (a Docker alias such as `host.docker.internal`, a DNS alias) gets `403` until that name is added to `VIDCOL_ALLOWED_HOSTS`.

## 📝 License

**AGPL-3.0** — Free to use, modify, and self-host. If you deploy a modified version as a service, you must open-source your changes. You may not sell this software or offer it as a paid service. See [LICENSE](LICENSE).

---

Built with 🖤 by [@rikachu225](https://github.com/rikachu225)
