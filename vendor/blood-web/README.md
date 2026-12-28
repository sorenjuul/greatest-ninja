# blood-web

> [!WARNING]
> This is experimental and very early — do not rely on it. It may change entirely or be removed without notice.

A web framework for [Blood](https://github.com/anomalyco/blood). Write pages and islands in one language; each page ships only the runtime it uses, from **0 B of JS and WASM** up to a full client-side app.

- **No user-written JS or TS.** Apps are Blood only. The framework itself ships about 3,300 lines of dependency-free JS (six files in `js/`): a DOM patcher plus optional canvas, WebGL2, audio, and Worker adapters.
- **Zero-import WASM.** Islands are freestanding `wasm32` with no host imports, no `wasm-bindgen`, and no Node, npm, or Vite in the build.
- **Server HTML stays put.** Islands hydrate in place: the browser downloads the WASM, runs `init`, builds the view, and adopts the server's DOM nodes instead of recreating them.

## What works today

**Shipped and proven** by tests and the examples:

| Feature | How |
| --- | --- |
| Static sites | `web_build.Site`: hashed assets, sitemap, `_headers`, build report |
| Build-time SSR + in-place hydration | `View.island_of` renders an island with its own `draw`; the client adopts nodes by `data-b` and `<!--b:N-->` markers |
| Automatic tiers | Tier 0: **0 B JS, 0 B WASM**. Tier 1 (copy, tabs, theme): `blood-dom.js`, **0 B WASM**. Tier 2: adds islands |
| Many islands, one module | `bw_open_entry` picks the island; instances share the WASM |
| Lazy loading | `.Load`, `.Idle`, `.Visible`, `.Interact`, and `.Manual` (booted by another island) |
| Messages between islands | `broadcast`, and `broadcast_sticky` for islands that load later |
| Browser graphics and audio | Canvas 2D, WebGL2, Web Audio, and `AudioWorklet` command buffers |
| Edge handler | Cloudflare Worker adapter (`web.WorkerReq` / `WorkerAction`) |
| Pure SPA | `bw_mount` with a keyed reconciler |

**Early or partial.** These are helpers with unit tests. You bring the server:

- `stream_chunk` and `Cell` holes for out-of-order streaming
- `LiveSession` for server-driven UI over SSE
- `Router` for matching URLs. There is no route derive, and apps handle history themselves (see `examples/crud`)

**Not built:** `web.serve` or any other HTTP host, a dev server, and hot reload. Hydration is not resumability: every island runs `init` and builds its view once on load.

## Measured sizes

JS measured Dec 27, 2026:

| File | Loaded when | Raw | Gzip (-9) | Brotli (-11) |
| --- | --- | ---: | ---: | ---: |
| `blood-dom.min.js` | Tier 1 and up | 33,681 B | 11,720 B | **10,527 B** |
| `blood-canvas2d.min.js` | Canvas 2D | 5,308 B | 1,913 B | **1,711 B** |
| `blood-gpu.min.js` | WebGL2 | 8,831 B | 2,890 B | **2,589 B** |
| `blood-audio.min.js` | Web Audio | 8,306 B | 3,210 B | **2,936 B** |
| `blood-worklet.min.js` | `AudioWorklet` | 4,685 B | 1,492 B | **1,327 B** |
| `blood-worker.min.js` | Cloudflare Worker, never sent to browsers | 7,679 B | 2,894 B | **2,625 B** |

WASM built with `blood 0.0.23` and `--opt z`, without `wasm-opt`:

| Module | Raw | Gzip (-9) | Brotli (-11) |
| --- | ---: | ---: | ---: |
| `counter.wasm` | 125,380 B | 47,759 B | **40,043 B** |
| `todo.wasm` (keyed list, forms, child component) | 143,726 B | 54,351 B | **45,476 B** |
| `crud.wasm` (router, auth, forms, 1k-row list) | 209,876 B | 87,664 B | **74,367 B** |

About 25 KB of Brotli is the floor for any island: it includes the allocator, the view builder, and the reconciler. For one tiny widget, hand-written JS is smaller. Islands on a page can share one module, so the floor is paid once.

`examples/landing` shows the tiers on one site:

| Route | Tier | JS | WASM |
| --- | --- | --- | --- |
| `/privacy`, `/404.html` | 0 | **0 B** (no `<script>` tag) | **0 B** |
| `/` | 1 | `blood-dom` | **0 B** |
| `/demo` | 2 | `blood-dom` | 2 lazy islands |

## Layout

- `pkg/web/` (`caps: []`, no `unsafe`, native and `wasm32`)
  - `view.blood`, `html.blood` — `View<Msg>`, HTML and SVG helpers, `Cell`, islands, Tier 1 client ops
  - `diff.blood`, `op.blood` — HTML rendering, keyed `Reconciler<Msg>`, and the `BWOP` binary patch format
  - `island.blood`, `cmd.blood` — `IslandHost<State, Msg>`, typed host commands (fetch, history, focus, timers), and event parsers
  - `safe.blood`, `route.blood` — `SafeHtml`, `SafeUrl`, URL and attribute checks, `Router`, forms, and `check_csrf`
  - `doc.blood`, `stream.blood`, `worker.blood` — documents and SEO, streaming and SSE helpers, Worker protocol
  - `canvas2d.blood`, `gpu.blood`, `audio.blood` — command buffers for the matching `js/` files
- `pkg/web_build/` — static site builder, plus `rewrite_css_urls` for bundled stylesheets
- `js/` — the runtime, its tests, and `serve.mjs` for local previews
- `examples/`
  - `counter/`, `todo/` — small islands; `todo` runs one app as static HTML, a no-JS form post, Live SSE frames, and WASM
  - `crud/` — client-side routes, an auth gate, validated forms, inline edit, load and retry, and 1,000 keyed rows
  - `landing/` — multi-page site using all three tiers
  - `blood-lang/` — port of blood-lang.org: 13 shared-module islands, WebGL2, audio, and a Worker

More: [landing-page migration guide](docs/migrating-a-landing-page.md) and the [original design note](docs/research.md), which describes more than what shipped.

## Build & test

```sh
blood check --all-errors
blood lint
blood test --engine native

# WASM islands
mkdir -p target
for app in counter todo crud; do
  blood build $app.root -o target/$app.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
done

# Example landing site -> target/landing-dist/
blood build landing.main -o target/landing-build
./target/landing-build

# Headless JS + WASM checks, size report, and a local preview
bun js/test.mjs
bun js/serve.mjs target/landing-dist 4173
```

### Windows x64

Requires LLVM 16+ (`clang.exe`, `lld-link.exe`, and `wasm-ld.exe`), MSVC C++ Build Tools with the Windows SDK, and [Bun](https://bun.sh) for `js/test.mjs` and `js/serve.mjs` (pass `-SkipJs` to skip the JS step). `scripts/build-windows.ps1` works in Windows PowerShell 5.1 and PowerShell 7, downloads and SHA-256-verifies the official Blood `0.0.23` Windows x64 archive (unless `-BloodBin` or `BLOOD_BIN` is set), and keeps `BLOOD_CACHE_DIR` and `--db` outside the checkout:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-windows.ps1
```

Pass `-LlvmBin <dir>` if LLVM is not in `C:\Program Files\LLVM\bin` or on `PATH`, or `-BloodZip <path>` to reuse a pre-downloaded `blood-0.0.23-windows-x86_64.zip` (still SHA-256-verified).
