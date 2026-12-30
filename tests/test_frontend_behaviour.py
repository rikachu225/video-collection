"""app.js behaviour under node: escaping, the prefetcher, grid layout cost, clip window sizing."""
import re

import pytest

from tests.test_frontend_wiring import (
    STATIC, _BENTO_DOM, _BENTO_HELPERS, _FAKE_DOM, _NO_RESIZE_OBSERVER, _app_section, _run_node, needs_node,
)

APP = (STATIC / "app.js").read_text(encoding="utf-8")


# ── Text never reaches innerHTML raw ─────────────────────────────────────────
# Clip titles come from whatever site a URL was downloaded from; names, folders and paths come
# from disk. Any of them can hold markup.

# Expressions that cannot carry outside text: numbers, constants, markup built right there.
_SAFE = {
    "folder.count", "pl.clips.length", "src.index", "src.folders", "src.videos", "eyeIcon", "path",
    'folder.hidden ? "Show folder" : "Hide folder"', 'isChecked ? "checked" : ""',
    "prefetchCache.get(clip.path) ? 'auto' : 'none'",
    "popupLoopStartVal", "popupLoopEndVal", "loopStartDisplay", "loopEndDisplay",   # formatTime()
}


def _template_at(src, i):
    """(interpolated expressions, end) of the template literal whose text starts at src[i]."""
    out = []
    while src[i] != "`":
        if src[i] == "\\":
            i += 2
        elif src.startswith("${", i):
            start = i = i + 2
            depth, nested = 1, []
            while depth:
                if src[i] == "`":
                    inner, i = _template_at(src, i + 1)
                    nested += inner
                depth += {"{": 1, "}": -1}.get(src[i], 0)
                i += 1
            out += nested if nested else [src[start:i - 1].strip()]
        else:
            i += 1
    return out, i + 1


def _raw_interpolations(src):
    raw = []
    for m in re.finditer(r"\.innerHTML\s*=\s*`", src):
        for e in _template_at(src, m.end())[0]:
            if e not in _SAFE and not re.match(r"(esc|encodeURIComponent|formatSize)\(", e):
                raw.append((src[:m.start()].count("\n") + 1, e))
    return raw


def test_the_scanner_sees_a_raw_name():
    assert _raw_interpolations("a.innerHTML = `<b>${clip.name}</b>${esc(x)}${y ? `${z.path}` : ''}`;") == [
        (1, "clip.name"), (1, "z.path")]


@pytest.mark.parametrize("script", ["app.js", "assistant.js"])
def test_every_name_put_into_html_is_escaped(script):
    assert _raw_interpolations((STATIC / script).read_text(encoding="utf-8")) == []


@needs_node
def test_esc_neutralises_markup_and_attribute_breakouts(tmp_path):
    out = _run_node(tmp_path, _app_section("HTML escaping"), r"""
console.log(JSON.stringify([esc(`<img src=x onerror="a('b')">&`), esc(null), esc(undefined), esc(0), esc("Tom's")]));""")
    assert out == ["&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;", "", "", "0", "Tom&#39;s"]


# ── Prefetcher ───────────────────────────────────────────────────────────────
_FETCH = r"""
let live = 0, peak = 0; const started = [];
const sizes = {};                                            // path -> bytes (default 10)
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const realSetTimeout = globalThis.setTimeout;
const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
globalThis.fetch = (u, { signal }) => new Promise((res, rej) => {
  const path = decodeURIComponent(u.split("/api/stream/")[1]); const size = sizes[path] ?? 10;
  live++; peak = Math.max(peak, live); started.push(path);
  let open = true; const end = () => { if (open) { open = false; live--; } };
  const t = realSetTimeout(() => res({ ok: true, headers: { get: () => String(size) },
    blob: async () => { end(); return { size }; } }), 5);
  signal.addEventListener("abort", () => { clearTimeout(t); end(); rej(Object.assign(new Error(), { name: "AbortError" })); });
});
"""
_FAST = "prefetchCache.START_DELAY = 0;\n"
_MANY = "const many = (f, n = 50) => Array.from({ length: n }, (_, i) => `${f}/${i}`);\n"


def _prefetch(tmp_path, scenario, fast=True):
    return _run_node(tmp_path, _FETCH, _app_section("Video Prefetch Cache"), _FAST if fast else "", _MANY,
                     "(async () => {" + scenario + "})().then((o) => { console.log(JSON.stringify(o)); process.exit(0); });")


@needs_node
def test_switching_folders_never_leaves_an_old_downloader_running(tmp_path):
    out = _prefetch(tmp_path, """
      for (const f of ["a", "b", "c", "d", "e"]) { prefetchCache.warm(many(f), f); await wait(20); }
      peak = 0; await wait(40); return { peak, last: started.at(-1)[0] };""")
    assert out == {"peak": 1, "last": "e"}


@needs_node
def test_a_folder_bigger_than_the_budget_is_not_downloaded(tmp_path):
    out = _prefetch(tmp_path, """
      prefetchCache.warm(many("big"), "big", prefetchCache.MAX_BYTES + 1); await wait(30);
      const big = started.length;
      prefetchCache.warm(many("ok", 3), "ok", 30); await wait(60);
      return { big, ok: started, cached: prefetchCache.get("ok/2") };""")
    assert out == {"big": 0, "ok": ["ok/0", "ok/1", "ok/2"], "cached": "blob:x"}


@needs_node
def test_clips_of_unknown_size_stop_at_the_budget_and_stay_stopped(tmp_path):
    """Theater clips carry no size: the response headers say it before the body is read."""
    out = _prefetch(tmp_path, """
      prefetchCache.MAX_BYTES = 25; const p = many("t", 6);
      prefetchCache.warm(p, "theater"); await wait(80); const first = started.length;
      prefetchCache.warm(p, "theater"); await wait(40);
      return { first, after: started.length, cached: p.filter((x) => prefetchCache.get(x)).length, live };""")
    assert out == {"first": 3, "after": 3, "cached": 2, "live": 0}


@needs_node
def test_clicking_through_folders_quickly_downloads_nothing(tmp_path):
    out = _prefetch(tmp_path, """
      prefetchCache.START_DELAY = 40;
      for (const f of ["a", "b", "c"]) { prefetchCache.warm(many(f), f); await wait(5); }
      const flicking = started.length; await wait(80);
      return { flicking, folder: started[0][0] };""", fast=False)
    assert out == {"flicking": 0, "folder": "c"}


# ── Grid layout reads the page once, not once per card ───────────────────────
@needs_node
def test_laying_out_a_grid_measures_it_once_and_matches_card_by_card(tmp_path):
    out = _run_node(tmp_path, _FAKE_DOM, _BENTO_DOM, _NO_RESIZE_OBSERVER, _app_section("HTML escaping"),
                    _app_section("Bento grid"), _app_section("Navigation"), _BENTO_HELPERS, r"""
const paths = Array.from({ length: 40 }, (_, i) => i === 7 ? "F/wide.mp4" : `F/${i}.mp4`);
renderFolder(paths);
const rows = (g) => g.children.map((c) => c.style.gridRowEnd);
const before = { cols: spans(browseGrid), rows: rows(browseGrid) };
browseGrid.children = [];
let reads = 0; const real = getComputedStyle; getComputedStyle = (el) => { reads++; return real(el); };
let captionReads = 0;   // each one makes the browser lay out that card, off-screen ones too
const items = paths.map((p) => { const card = new FakeTile("video-card", p); browseGrid.appendChild(card);
  Object.defineProperty(card.children[1], "offsetHeight", { get() { captionReads++; return 40; } });
  return { card, cols: state.currentFolderLayouts[p]?.tileCols }; });
layoutBentoCards(browseGrid, items, "browse");
console.log(JSON.stringify({ reads, captionReads, same: JSON.stringify(before) === JSON.stringify({ cols: spans(browseGrid), rows: rows(browseGrid) }), wide: before.cols[7] }));
""")
    assert out == {"reads": 1, "captionReads": 1, "same": True, "wide": 3}


# ── Clip windows: any size, always the clip's shape ──────────────────────────
def _sizing(tmp_path, expr):
    return _run_node(tmp_path, _app_section("Clip window sizing"), f"console.log(JSON.stringify({expr}));")


@needs_node
def test_dragging_a_corner_keeps_the_clip_shape_in_whichever_direction_moves_most(tmp_path):
    out = _sizing(tmp_path, """[
      aspectDragWidth(800, 450, 400, 0, 16/9, 320),        // sideways
      aspectDragWidth(800, 450, 0, 450, 16/9, 320),        // straight down grows it too
      aspectDragWidth(800, 450, -300, 10, 16/9, 320),      // shrinking
      aspectDragWidth(800, 450, -900, -900, 16/9, 320)]""")
    assert out == [1200, 1600, 500, 320]


@needs_node
def test_a_window_the_user_enlarged_is_not_squeezed_back_to_the_screen(tmp_path):
    out = _sizing(tmp_path, """[
      popupSize({ width: 6000, ar: 9/16, chrome: 80, viewW: 1920, viewH: 1080, free: true }),
      popupSize({ width: 6000, ar: 16/9, chrome: 80, viewW: 1920, viewH: 1080, free: false }),
      popupSize({ width: 1000, ar: 9/16, chrome: 80, viewW: 1920, viewH: 1080, free: false }),
      popupSize({ width: 10, ar: 1, chrome: 80, viewW: 1920, viewH: 1080, free: true })]""")
    assert out[0] == {"width": 6000, "height": 10747}
    fit_w, fit_h = 1920 * 0.95, 1080 * 0.92
    for size in out[1:3]:                                    # a window nobody enlarged still opens on-screen
        assert size["width"] <= fit_w + 1 and size["height"] <= fit_h + 1
    assert out[3] == {"width": 320, "height": 400}


def test_an_oversized_popup_can_be_scrolled_to_its_corner():
    css = (STATIC / "styles.css").read_text(encoding="utf-8")
    rule = re.search(r"\.video-popup-overlay\.video-popup-draggable-overlay\s*\{([^}]*)\}", css).group(1)
    assert re.search(r"overflow:\s*auto", rule)


@needs_node
def test_a_drag_handle_keeps_the_pointer_until_it_is_released(tmp_path):
    """The browser's own video controls swallow a mouseup that lands on them, so a resize
    released over the play bar never ended. Pointer capture sends the release to the handle."""
    out = _sizing(tmp_path, """(() => {
      const held = []; let down;
      const el = { addEventListener: (type, fn) => { if (type === "pointerdown") down = fn; },
                   setPointerCapture: (id) => held.push(id) };
      const on = (button) => ({ closest: (sel) => (button && sel === "button" ? {} : null) });
      captureDrag(el, "button");
      down({ button: 0, pointerId: 7, target: on(false) });   // the handle itself
      down({ button: 0, pointerId: 8, target: on(true) });    // a button in it must stay clickable
      down({ button: 2, pointerId: 9, target: on(false) });   // right click
      return held; })()""")
    assert out == [7]


def test_every_clip_window_drag_ends_when_the_mouse_is_released():
    popup = APP[APP.index("async function playVideo"):APP.index("// ── Theater ─")]
    assert popup.count("captureDrag(") == 2                    # header and corner
    move = popup[popup.index("function onMouseMove"):popup.index("function onMouseUp")]
    assert "e.buttons & 1" in move                             # safety net: a release nobody reported
    assert "captureDrag(handle)" in APP[APP.index("function buildWorkspacePanels"):]
    glob = APP[APP.index("// Global mouse handlers for drag & resize"):]
    assert re.search(r"\(dragState \|\| resizeState\) && !\(e\.buttons & 1\)", glob)


def test_releasing_a_resize_over_the_backdrop_does_not_close_the_player():
    """The shape lock can leave the pointer outside the window; the click that follows mouseup
    then lands on the overlay, whose click handler closes the popup."""
    body = APP[APP.index("async function playVideo"):APP.index("// ── Theater ─")]
    assert re.search(r"e\.target === overlay && !popupDragEnded", body)
    assert "popupDragEnded = true" in body


@needs_node
def test_an_enlarged_popup_does_not_take_over_the_workspace(tmp_path):
    """Popup geometry and workspace panels share one saved entry per clip. A resized popup keeps
    its place there; one bigger than the screen is scaled down to it. A panel the user enlarged
    in the workspace itself (free: false) is left alone."""
    out = _sizing(tmp_path, """[
      workspaceGeometry({ left: 30, top: 40, width: 500, height: 400, free: true }, 1920, 1080),
      workspaceGeometry({ left: 300, top: 0, width: 3000, height: 5400, free: true }, 1920, 1080),
      workspaceGeometry({ left: -50, top: 0, width: 3000, height: 1700, free: false }, 1920, 1080)]""")
    assert out[0] == {"left": 30, "top": 40, "width": 500, "height": 400}
    assert out[1] == {"left": 300, "top": 0, "width": 540, "height": 972}
    assert out[2] == {"left": -50, "top": 0, "width": 3000, "height": 1700}
    body = APP[APP.index("async function openWorkspace"):APP.index("function closeWorkspace")]
    assert "workspaceGeometry(saved, window.innerWidth, window.innerHeight)" in body
