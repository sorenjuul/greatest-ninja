<p align="center"><img src="assets/icon.svg" alt="The Greatest Ninja logo" width="128" height="128"></p>

# The Greatest Ninja

**Developed by [Soren Juul](https://github.com/sorenjuul)** — [github.com/sorenjuul](https://github.com/sorenjuul) · source: [github.com/sorenjuul/greatest-ninja](https://github.com/sorenjuul/greatest-ninja)

An old-school, one-player 2D ninja fighting game for the browser — written in [Blood](https://github.com/anomalyco/blood) on the [blood-web](https://github.com/anomalyco/blood-web) platform.

Live now at **https://the.greatest.ninja** (apex `greatest.ninja` redirects there) — see [Deploy](#deploy) to run your own copy.

Branding: `assets/icon.svg` is The Greatest Ninja logo, `assets/social-preview.png` (1280×640) is the GitHub repository social preview image (upload it under Settings → Social preview), and the site serves the same logo as `favicon.svg`/`favicon-32.png`/`apple-touch-icon.png` plus `og-image.png` (1200×630) for link previews.

## The game

You are the white-clad ninja. Climb ten belts — white, yellow, orange, green, blue, purple, brown, red, black and finally 10th dan — by beating a rival ninja in a best-of-three-rounds duel.

- **Points per round:** first to **6 points**. Head strikes score **2**, body/leg strikes score **1**, and a sweep or flying kick drops the opponent for a **knockdown**.
- **Rounds:** best of three. Win two rounds to take the match and the next belt.
- **Ten themed stages:** The Old Dojo, Sunset Torii, Bamboo Grove, Mountain Shrine, Moonlit Castle, Cherry Blossom Yard, Storm Pier, Lava Fortress, Snow Temple, The Summit.
- **You are the black ninja.** Your belt, headband and the HUD belt badge take the colour of the belt you currently hold — white, yellow, orange, green, blue, purple, brown, red, black, gold — and change every time you win a promotion.
- **Ten opponents, ten fighting styles:** KENJI (karate), SORA (capoeira — sweeps and flying kicks), TAKE (boxing — a small, fast fighter who only punches), KAZE (kung fu — long kicks), MIST (shinobi — jump-ins and evasion), YORU (taekwondo — high-kick specialist), TETSU (jiu-jitsu — the big grappler: taller, heavier, longer reach, slower), ONI (muay thai), KURO (kyokushin), and THE MASTER (grandmaster). Each has its own outfit and silhouette matched to the style — karate gi and red hachimaki, shirtless capoeira with baggy pants and a cord belt, blue trunks with big red gloves, crimson kung-fu robe with topknot and hand wraps, shinobi hood, white taekwondo dobok with blue belt, big bald jiu-jitsu kimono, muay-thai shorts with mongkol headband and wraps, bald kyokushin gi, and a white-gold robe with long white beard for the grandmaster — plus its own AI weights; body size scales sprite, reach and speed (the player stays the black hooded ninja).

### Scoring

Every run starts at the white belt with a score of 0. The score is shown live in the HUD (`SCORE 12,300`) and is banked when the run ends:

| Action | Score |
| --- | --- |
| Clean strike | **100 per round point** — head punch / kick / flying kick 200, body punch / sweep / flying punch 100 |
| Combo (consecutive clean hits without being hit) | **+50 per step** above the first hit, up to +250 |
| Counter hit (striking an opponent mid-attack) | **+100** |
| Knockdown | **+100** |
| Blocking an opponent's strike | **+20** |
| Winning a round | **+500**, plus **+100 per round point your opponent did not score** (a 6–0 round is +1,100) |
| Winning a match (a belt) | **+500 × belt number** (white belt 500 … 10th dan 5,000), plus **+250** for a 2–0 sweep |

So the better you fight — clean hits, combos, counters, shutouts, sweeps and higher belts — the higher the score. Being hit resets your combo.

**A run ends when you lose a match or clear all ten belts** (one credit, arcade style). Losing shows `FINAL SCORE`; beat THE MASTER and you get `THE GREATEST NINJA` screen with the final score. Either way, press Enter to return to the title and start a new run.

### Global top 100

- The **title screen** shows the current #1 high score (name + score), the number of places taken, or the cutoff score once the board is full, and a **TOP 100** link to the leaderboard page.
- The **top 100** leaderboard is stored in a Cloudflare **Durable Object** (`Leaderboard`, SQLite-backed, free plan) as a single global, single-threaded list. The title screen reads the top 3 and the cutoff from it.
- When a run ends with a score of more than 0 and it would enter the top 100 (the board has fewer than 100 entries, or your score beats the 100th), the game opens a **name entry** screen: type a name or alias (up to 12 characters — letters and digits in any script, including æøå/ÆØÅ and other accented letters, plus space `_ - .`; uppercase; other punctuation is dropped), submit, and your score is verified and placed. Your name is remembered in `localStorage`. You can SKIP to leave the board untouched.
- **Separate leaderboard page: `/highscores`** — server-rendered by the Worker from the Durable Object, listing all 100 best runs with place, name, score and the belt/dan reached.
- The result screen shows either `TOP 100 ENTRY SECURED — RANK #n` or a reason (did not make the top 100, run expired, could not be verified, network error).

### Real-time duel (1v1 via share link)

- Open `/duel` (the **DUEL** chip next to TOP 100 on the title screen): type your name, press **CREATE LINK**, and send the URL (`/duel/<16-hex id>`) to your rival.
- Your rival opens the link, types a name and presses **JOIN DUEL**. Both pages connect a WebSocket to a **Durable Object room** created for that duel id (`idFromName("duel:" + id)`). The room holds the game state (names, match seed, who is present, the `go` signal) and relays the input frames between the two players.
- **One seat per player**: the room remembers which seats have been taken (`taken.p` / `taken.o`, persisted with the room), and once a seat is taken — or the room is already paired — every later connection to that room is refused with `full` and WebSocket close code 4003. A shared link therefore can never be taken over or joined by a third player, even if one of the two players drops; the refused lobby shows `THIS DUEL IS FULL`.
- The match is **best of 5 rounds — first to 3 round wins** takes the duel; a round is still first to 6 round points. **There is no score in duel mode** (no score in the HUD, no hit/combo/round/belt bonuses, nothing submitted to the top 100).
- The fight is a **deterministic simulation with rollback netcode**: both browsers run the same Blood wasm from tick 0 with the room's seed and sample one input byte per 120 Hz tick (held directions/block + press edges for jump/punch/kick). Your own byte is applied to the **very tick you press it — zero input delay**; the rival's input is *predicted* (last confirmed directions/block, attack edges stripped so a punch never repeats). Your input goes on the wire as **change-only events** `ik <tick> <byte>`: one message the moment a direction/block/attack changes (a punch is two changes: press and release), plus a heartbeat every 32 ticks so the rival's confirmation watermark keeps advancing while you idle — roughly 4–12 messages/s per player instead of 30+. Each tick a compact 15-field snapshot of the gameplay state (both fighters, phase timers, round/score counters, hitstop) goes into a 64-tick ring. When the rival's real byte for a tick arrives and differs from what was predicted, the client **restores the snapshot at that tick and re-simulates up to the present** with the real inputs (`duel_rollback`); audio/FX/popups/particles are suppressed while re-simulating so nothing replays twice. If the rival's data falls more than 48 ticks behind, the simulation waits rather than guessing further; 8 s of silence shows `CONNECTION LOST`. The rival's left/right is mirrored (each client controls their own fighter). The host is the black ninja (left), the guest the plum ninja (right); both names are shown in the HUD.
- **Free-tier cost**: the room is a SQLite Durable Object and uses the **WebSocket Hibernation API** (`state.acceptWebSocket` + `webSocketMessage`/`webSocketClose` handlers, socket role in `serializeAttachment`), so an idle or waiting room holds no duration billing and the object sleeps between messages. Cloudflare counts incoming WebSocket messages at a **20:1 ratio** against the 100k/day Durable Object request allowance (2 million messages/day). With change-only events a two-minute duel costs ~2,000–3,000 messages (~100–150 request-equivalents), so ~500 duels (1,000 players) in a day use well under half the daily allowance; single-player runs use ~3–6 DO requests each (start + top + replay chunks). Each duel writes ~6 storage rows (the 100k/day writes budget: room init + alarm, two hellos, one disconnect, one `done`, then `deleteAll()`); messages over 160 chars are dropped and each socket is capped at 240 messages/s (closed with 4008). Storage work elsewhere is O(1) per request: `/api/start` does not scan pending challenges (a 10-minute alarm sweeps expired ones and reschedules itself only while rows remain), `/api/continue` reuses the challenge held on the replay session instead of re-reading it, and the board list for `/api/top`/`/highscores` is cached in DO instance memory and refreshed on every write. Static asset requests are free and unlimited; the Free plan has no payment attached, so quota exhaustion returns errors rather than charges.
- When the match ends both sides show the result (`YOU WIN THE DUEL 3–1` / `DUEL LOST 1–3`); Enter returns to the title. Once both players are done the Durable Object wipes its storage and closes the room, so the link stops working (`THIS DUEL HAS ENDED`); abandoned rooms are removed by an alarm after an hour. If the rival leaves or the socket drops, the other side sees `CONNECTION LOST`.

**Duel wire protocol** (WebSocket `/api/duel/ws?id=<id>&role=p|o`, text frames): `hi <name>` → the room answers both players `go <seed>|<pName>|<oName>` once both are present; `ik <tick> <byte>` change-only input events (hex byte; holds until the next event, heartbeat every 32 ticks) are relayed to the rival; the rival strips attack edge bits from carried-over ticks; `done` from each player → the room is wiped and closed; `bye` or a dropped socket → the rival gets `peer-left`; a connection for a seat that is already taken or a room that is already paired gets `full` and close code 4003; a socket for an unknown or finished room gets `gone` and close code 4004.

### Anti-cheat: server-side replay verification

You cannot submit a score number at all. The API never accepts a score — the server derives it by re-simulating your run:

1. When you press start, the game asks `POST /api/start`. The Durable Object creates a random, single-use **challenge**: a 16-hex id plus a 64-bit **seed**, kept in Durable Object storage with a 2-hour TTL.
2. The game reseeds its gameplay RNG with that seed and records **one input byte per 120 Hz simulation tick** (held directions/block + press edges for jump/punch/kick/confirm) from the start of the run until it ends (`src/game.blood`: `rec: Vec<u8>`). Cosmetic effects use a separate RNG so they do not perturb the simulation.
3. At run end the game submits `POST /api/submit` with `{cid, name, rec}` (the transcript base64-encoded). The submitted score is not sent and not trusted.
4. The Durable Object instantiates **the same Blood wasm** (`worker/game.wasm`, compiled from the same source as the game, no imports) and replays the transcript headlessly through `gn_replay_begin/run/end` (`src/replay.blood`) — same fixed 8.333 ms ticks, same AI, same RNG. If the transcript ends without finishing a run it is rejected (`ERR invalid`); otherwise the **replayed** final score, belts cleared and run status are authoritative.
5. Only the replayed score can enter the top 100; the challenge is then deleted so the run can never be submitted twice (`ERR expired`). A fake score can't be posted because no endpoint takes a score.

Pending challenges are capped at 2000 per sweep (`MAX_CHALLENGES`), and a challenge is rejected once its 2-hour TTL has passed even before the sweep deletes it.

Because Workers Free allows 10 ms CPU per request, replay is chunked: `POST /api/submit` replays the first `TICK_BATCH` ticks and returns `MORE`; the game calls `POST /api/continue` with the cid until the Durable Object answers `OK <rank> <score>` or `ERR <code>`. If the Durable Object was evicted between chunks, it answers `RESTART` and the game resends the transcript. Challenges, replay sessions, the wasm memory buffer and the verified score never leave the Durable Object.

**API summary**

| Route | Method | Reply |
| --- | --- | --- |
| `/api/start?v=<ver>` | POST | `ok <cid> <seed>` (also counts a play for that game version) |
| `/api/submit` | POST `{cid, name, rec}` | `MORE` · `OK <rank> <score>` · `ERR <code>` |
| `/api/continue` | POST `{cid}` | `MORE` · `RESTART` · `OK …` · `ERR …` |
| `/api/top?limit=N` | GET | `count <n>`, `cutoff <score>`, then `name|score|rank|cleared` lines |
| `/api/ping` | POST `<version>` | `ok` — counts a visit for that game version (sent on every page load) |
| `/stats` | GET | Raw plain-text traffic counters: totals, `reset_in <secs>`, per-version and per-UTC-day breakdown |
| `/highscores` | GET | HTML leaderboard page (top 100) |
| `/outage` | GET (static asset) | The out-of-allowance page (see below) with a live countdown to 00:00 UTC; `/outage.html` redirects to it |
| `/api/reset` | POST + header `x-admin-key` | `ok reset` — clears the board and pending challenges. Only works when the Worker secret `ADMIN_KEY` is set and matches the header; otherwise 404. (`printf '%s' KEY | npx wrangler secret put ADMIN_KEY` / `npx wrangler secret delete ADMIN_KEY`) |
| `/api/admin/board` | POST + header `x-admin-key` | Board moderation, same `ADMIN_KEY` gate: body `{ remove: ["NAME"], rename: [{ from: "OLD", to: "NEW" }] }` → `ok <changed>` |

If `/api/start` is unreachable (e.g. serving `dist/` with a plain static server), the game switches to an **OFFLINE** mode: you can still play, but runs are not submitted and no name entry is offered.

### Traffic stats (raw data)

The game client reports its version (`GAME_VERSION` in `src/version.blood` — bump it when releasing) with three tiny events, all counted in the global Durable Object under one `stats` row: a **visit** beacon on every page load (`POST /api/ping`), a **play** when a single-player run starts (`/api/start?v=`), and a **duel** when a duel link is created (`/api/duel/new?v=`). Counters are kept as totals, per game version and per UTC day (last 31 days), and exposed as plain text — no UI — at **`GET /stats`**:

```
since 2026-12-28T21:40:00.840Z
visits 3
plays 2
duels 1
reset_in 8400
versions:
  1.0.0 visits=2 plays=1 duels=1
...
days:
  2026-12-28 visits=3 plays=2 duels=1
```

Each event costs one Durable Object request and one row write; the stats row is cached in DO instance memory (reloaded from storage after a wake). Each event also logs a line (`gn visits v=1.0.0 2026-12-28`) visible in `wrangler tail`.

### Out of Cloudflare allowance page

`site/public/outage.html` (copied to `dist/outage.html` and served by Cloudflare's static asset handling at `/outage`, so it is free and unlimited and keeps working even when the Worker cannot run) is the apology page: it explains **why** it is shown (today's free Cloudflare allowance for requests / storage operations has been used up), apologises, and shows a **live countdown to the next 00:00 UTC reset** computed in the browser.

- The Worker serves it (status 503, `Retry-After: <seconds till reset>`) for `/highscores` when a Durable Object call fails, and as plain `ERR quota <seconds>` with status 503 for `/api/*` routes.
- Durable Object request handlers no longer swallow errors, so allowance/storage failures reach the Worker instead of becoming a bare `ERR server`.
- The game client redirects the browser to `/outage` (host command `CMD_NAVIGATE = 34` in the patched `vendor/blood-web/js/blood-dom.js`) whenever an API reply has HTTP status **429 or 503** — this also covers Cloudflare rejecting Worker invocations at the edge once the daily Worker request quota is exhausted. Plain network failures still fall back to the offline mode instead of redirecting.

### Moves

| Input | Standing | Crouching (hold `S`/`↓`) | Airborne (press `W`/`↑` first) |
| --- | --- | --- | --- |
| Punch (`J` / `Z`) | High punch — 2 pts | Low punch — 1 pt | Flying punch — 1 pt |
| Kick (`K` / `X`) | High kick — 2 pts | Sweep — 1 pt + knockdown | Flying kick — 2 pts + knockdown |
| Block (`L` / `C` / `Shift`) | Blocks punches and kicks | — | — |

Movement: `A`/`D` or `←`/`→` (hold to advance or back off), `W`/`↑` jump, `S`/`↓` crouch. `Enter`/`Space` starts and confirms, `M` toggles sound.

Rules of the duel: **crouching dodges high attacks, jumping clears low attacks, and a sweep beats a block.**

On phones and tablets an on-screen D-pad (back/forward/jump/crouch) and three buttons (BLOCK, KICK, PUNCH) appear automatically; tapping the canvas starts and confirms. Their size scales with the viewport (44 px minimum taps), they respect notch/home-indicator safe areas, and they are translucent so fighters stay visible underneath. A `SOUND ON`/`SOUND OFF` button is always reachable on touch devices (top of menus, between the controls in a fight) and stays in sync with `M`. Next to it is a fullscreen button: tapping the stage or the button enters fullscreen (landscape locked where the browser allows), and tapping it again leaves fullscreen. On iPhone, where Safari has no element fullscreen API, the fullscreen button shows a short hint to add the game to the Home Screen; the web app manifest (`display: fullscreen`, standalone web-app meta tags and 192/512/maskable icons) opens it without browser chrome from there. The game page also disables double-tap and pinch zoom (`touch-action: none`, locked viewport and iOS gesture handlers), so missed button taps never zoom the page. In portrait phones a `ROTATE YOUR DEVICE` overlay asks for landscape (with a `PLAY IN PORTRAIT` fallback). During the name entry screen a text field and SUBMIT/SKIP buttons are rendered as real DOM controls so the on-screen keyboard works on phones.

Your best belt and your name are remembered in `localStorage`.

## How it is built

Everything that runs in the browser — the game loop, fighters, AI, hit rules, stage and character rendering, HUD, and even the retro PCM sound effects and chiptune music — is **Blood** compiled to a freestanding `wasm32-unknown-unknown` module (~250 KB, zero host imports).

It runs on **blood-web**, Anomaly's web platform for Blood:

- `pkg/web` (`web.View`, `web.Cmds`, `web.IslandHost`) drives a single lazy-loaded WASM island.
- `js/blood-dom.js` is the BWOP DOM microkernel that loads the island and pumps host commands. Our vendored copy adds four host commands: `CMD_WS_OPEN/SEND/CLOSE` (kinds 31–33; host events 21–23 arrive in Blood as `HostEvent.Unknown`) for the real-time duel, and `CMD_NAVIGATE` (kind 34) for the out-of-allowance redirect. Only this patched file is vendored (the unused unminified audio/canvas duplicates, the unused `blood-dom.min.js` and the upstream vendor test files were removed to keep the repo lean).
- `js/blood-canvas2d.min.js` applies the game's BWC2 Canvas 2D command buffer (`web.Canvas2d`) every animation frame. The game renders in a fixed 960×540 logical stage letterboxed to any viewport, with all motion driven by a 120 Hz fixed-timestep simulation and rendered on every `requestAnimationFrame` — so it stays smooth on 60 Hz, 120 Hz and 160 Hz displays.
- `js/blood-audio.min.js` applies the BWAU Web Audio command buffer (`web.AudioBuf`): 34 synthesized PCM sounds generated in Blood — randomized variant sets (three punch whooshes, three kick whooshes, sweep, three light and three heavy impacts layered with thump, transient snap and resonant ring, knockdown, three blocks, two jumps, two lands, gong, two crowd cheers, win/lose/promote jingles, blip, ready), combo-pitched score chimes, and four looping percussion stage themes keyed to the ladder rank (A–D; duels use theme D). Hits vary gain, pitch (±6–8 %) and stereo pan each time they play. Audio starts on your first keypress/tap: the AudioContext is only created and resumed inside that gesture, so browsers' autoplay policy is satisfied with no console warning.
- `pkg/web_build` (`web_build.Site`) statically renders `index.html`, content-hashes assets, and emits `_headers`, `sitemap.xml` and `robots.txt`.

The vendored copy of blood-web lives in `vendor/blood-web/` (see `vendor/blood-web/REVISION`).

### Source map

| File | Role |
| --- | --- |
| `src/main.blood` | WASM exports (`bw_open`, `bw_mount`, `bw_event`, `bw_notify`, `bw_flush`, ...), DOM view with the canvas, touch controls, title TOP 100 link and name-entry box, host-event/fetch routing |
| `src/game.blood` | Game state machine (Title → Intro → Ready → Fight → RoundEnd → MatchEnd → Defeat/Victory/NameEntry/Result), fixed-timestep loop, scoring, input transcript recording, hit resolution, opponent AI, effects, input handlers, duel mode hooks |
| `src/net.blood` | Score formatting, name sanitizing, `/api/top` parsing, challenge/top/submit reply handling, title reset, name entry submit flow, `CMD_NAVIGATE` outage redirect |
| `src/version.blood` | `GAME_VERSION` reported with visit/play events |
| `src/duel.blood` | Real-time 1v1 duel: WebSocket host commands, room protocol (`hi`/`go`/`ik`/`peer-left`/`gone`/`full`/`done`), change-only input events + heartbeat, input rings, rollback netcode (`DuelSnap` ring, prediction, rollback + re-simulation), duel rules (best of 5, no score), lobby actions |
| `src/replay.blood` | Headless replay exports (`gn_replay_begin`, `gn_replay_run`, `gn_replay_byte`, `gn_replay_info`, `gn_replay_end`) used by the Durable Object to verify a run |
| `src/fighter.blood` | Fighter state machine, move table (startup/active/recovery, reach, height, knockdown), hit evaluation |
| `src/ladder.blood` | The ten belts, opponents and AI difficulty numbers |
| `src/render.blood` | Canvas 2D renderer: ten stages, procedural ninja poses, HUD, popups, particles, all screens |
| `src/sfx.blood` | PCM synthesis (band-limited whooshes, layered impacts with resonant ring, gong, crowd, jingles, four percussion-driven stage themes), per-play gain/pitch/pan variation and audio command builders |
| `src/rng.blood` | Deterministic xorshift RNG |
| `src/*_tests.blood` | Unit and flow tests (`blood test`) |
| `site/main.blood` | Static site builder (`web_build.Site`); `site/public/outage.html` is the out-of-allowance page |
| `site/styles.css`, `site/public/` | Page CSS (including name entry, credit link, sr-only SEO text and 404 page), ninja logo favicon + apple-touch-icon, OG image (`og-image.png`), `outage.html`, Press Start 2P font, fullscreen/gesture helper (`fullscreen.js`), web app manifest and 192/512/maskable icons |
| `assets/icon.svg`, `assets/social-preview.png` | Repo branding: The Greatest Ninja logo and GitHub social preview image |
| `worker/index.js` | Cloudflare Worker: HTTP→HTTPS redirect, apex/www→`the.greatest.ninja` 301s, `/api/*` routes, `/highscores` page, `/duel` and `/duel/<id>` (serves the island with `data-bw-state`), `Leaderboard` Durable Object for the top 100 (challenges, wasm replay verification) and the per-duel room (`/api/duel/init`, `/api/duel/ws`: hibernatable WebSocket pair, relay, `go`, `done`, wipe with `deleteAll()`, TTL alarm) |
| `worker/game.wasm` | Build artifact: copy of `target/greatest-ninja.wasm` imported by the Worker to verify runs |

## Build

Prerequisites:

- Blood `0.0.25` (`curl -fsSL https://blood-lang.org/install.sh | sh`)
- Clang 16+ and `wasm-ld` (LLVM `lld`)

```sh
sh build.sh
```

That runs `blood check`, `blood test`, builds `target/greatest-ninja.wasm`, copies it to `worker/game.wasm` for the verification Worker, builds the site generator, and writes the deployable static assets to `dist/`.

Local preview with the full Worker + Durable Object (scores work end to end):

```sh
npx wrangler dev            # http://127.0.0.1:8787
```

Static-only preview (plays OFFLINE — no high scores):

```sh
bun -e 'Bun.serve({ port: 4173, routes: { "/*": { dir: "dist" } } })'
# or any static file server: python3 -m http.server -d dist 4173
```

## Deploy

Everything is deployed for free on one Cloudflare Worker (`worker/index.js`) with static assets from
`dist/` and one Durable Object namespace (`Leaderboard`, SQLite-backed — Durable Objects are
available on the Workers Free plan with SQLite storage). No server, database or paid plan is needed.

The live instance runs at **https://the.greatest.ninja**. To deploy your own copy, edit
`wrangler.jsonc`: change the Worker `name` and the `routes` to your own domain (or remove `routes`
to serve only from your `*.workers.dev` subdomain). Then:

```sh
npx wrangler login   # one-time browser OAuth
sh deploy.sh         # builds if needed, then: npx wrangler deploy
```

`wrangler.jsonc` at the repo root wires it together: `main: worker/index.js`, static `assets` from
`dist/` with an `ASSETS` binding and `run_worker_first` (so the Worker handles redirects/APIs before
static files), the `LEADERBOARD` Durable Object binding and its `new_sqlite_classes` migration, and a
`CompiledWasm` rule so the Worker can import `worker/game.wasm` (the same Blood wasm the browser
runs). `dist/_headers` (Cloudflare format: immutable caching for `/assets/*`, `application/wasm`)
applies automatically. Re-running `sh deploy.sh` ships a new version to the same URL.

The owner-only endpoints (`/api/reset`, `/api/admin/board`) stay disabled until you set a strong
secret yourself — it is never stored in the repo:

```sh
printf '%s' "$(openssl rand -hex 32)" | npx wrangler secret put ADMIN_KEY
```

Free-tier budget: 100,000 requests/day, 10 ms CPU per invocation. Replay verification is chunked
(`TICK_BATCH` ticks per request) to stay well under the CPU limit; the leaderboard lives in a single
Durable Object (`idFromName("global")`) with a few storage reads/writes per run.

**Domain routing.** `wrangler.jsonc` attaches the Worker to three custom domains: `the.greatest.ninja` (the game) plus `greatest.ninja` and `www.greatest.ninja`, which the Worker answers with a permanent `301` redirect to `https://the.greatest.ninja` (same path and query); plain `http://` requests redirect to HTTPS as well. `sh deploy.sh` ships the Worker and the custom-domain routes together; Cloudflare creates the DNS records and certificates for custom domains automatically. To reuse this setup with your own domain, put its nameservers on Cloudflare and change the routes in `wrangler.jsonc`.

## Tests

```sh
blood --db target/blood-store test
```

Covers move timings, stance/height rules (crouch vs high, jump vs low, block vs sweep), round points, the run scoring system (hits, combos, counters, knockoffs, blocks, round/bout bonuses), round/match/defeat/title flow, name-entry qualification, challenge/top/submit reply parsing, name and score formatting, duel rules (best of 5, first to 3, no score, mirrored input bytes, change-only input events, same-tick local input, prediction without attack repeats, rollback re-simulation after a mispredicted byte, freeze window), AI ladder ordering, a bot that plays and beats the white belt end to end, and a **recorded run that replays headlessly through `gn_replay_*` to the exact same final score** — the same verification the Durable Object runs.

## License

The game's source code in this repository is released under the [MIT License](LICENSE).
Vendored [blood-web](vendor/blood-web) is MIT-licensed by Anomaly (see `vendor/blood-web/LICENSE`).
The Press Start 2P font is distributed under the SIL Open Font License 1.1 (see
`site/public/fonts/OFL.txt`).
