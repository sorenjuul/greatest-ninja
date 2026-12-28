import GAME_WASM from "./game.wasm";

const TOP_LIMIT = 100;
const CHALLENGE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_CHALLENGES = 500;
const MAX_TICKS = 300000;
const MAX_BODY = 500000;
// Ticks replayed per request. Workers Free allows 10 ms CPU per invocation; the wasm
// replay costs ~0.4 us per tick, so 6000 ticks is ~2-3 ms CPU and the client asks
// for the next slice via /api/continue.
const TICK_BATCH = 6000;
const MAX_SESSIONS = 8;

const BELT_TITLES = [
  "WHITE BELT", "YELLOW BELT", "ORANGE BELT", "GREEN BELT", "BLUE BELT",
  "PURPLE BELT", "BROWN BELT", "RED BELT", "BLACK BELT", "10TH DAN", "10TH DAN",
];

const text = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

function cleanName(raw) {
  const s = String(raw ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9 _.-]/g, "")
    .replace(/^\s+/, "")
    .slice(0, 12)
    .replace(/\s+$/, "");
  return s.length ? s : "NINJA";
}

function hex(bytes) {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function groupScore(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/start" || path === "/api/submit" || path === "/api/continue" || path === "/api/top") {
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      return stub.fetch(request);
    }
    if (path === "/api/reset" && request.method === "POST") {
      const key = env.ADMIN_KEY;
      if (!key || request.headers.get("x-admin-key") !== key) return text("ERR notfound", 404);
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      return stub.fetch(request);
    }
    if (path === "/highscores" || path === "/highscores/") {
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      const res = await stub.fetch(new Request("https://leaderboard.internal/api/top?limit=100"));
      return new Response(renderHighscores(await res.text()), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }
    const res = await env.ASSETS.fetch(request);
    if (res.status === 404 && (request.method === "GET" || request.method === "HEAD")) {
      const page = await env.ASSETS.fetch(new Request(new URL("/404.html", url).toString(), { method: "GET" }));
      if (page.ok) {
        return new Response(request.method === "HEAD" ? null : page.body, {
          status: 404,
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
      }
    }
    return res;
  },
};

export class Leaderboard {
  constructor(state, env) {
    this.state = state;
    this.storage = state.storage;
    this.env = env;
    this.sessions = new Map();
    this.exports = null;
  }

  wasm() {
    if (!this.exports) {
      const instance = new WebAssembly.Instance(GAME_WASM, {});
      this.exports = instance.exports;
    }
    return this.exports;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/api/start" && request.method === "POST") return await this.start();
      if (path === "/api/top") return await this.top(url);
      if (path === "/api/submit" && request.method === "POST") return await this.submit(request);
      if (path === "/api/continue" && request.method === "POST") return await this.continueSession(request);
      if (path === "/api/reset" && request.method === "POST") return await this.reset();
    } catch (err) {
      return text("ERR server", 500);
    }
    return text("ERR notfound", 404);
  }

  async start() {
    const now = Date.now();
    await this.pruneChallenges(now);
    const rand = crypto.getRandomValues(new Uint8Array(16));
    const cid = hex(rand.subarray(0, 8));
    let lo = (rand[8] | (rand[9] << 8) | (rand[10] << 16) | (rand[11] << 24)) >>> 0;
    const hi = (rand[12] | (rand[13] << 8) | (rand[14] << 16) | (rand[15] << 24)) >>> 0;
    if (lo === 0 && hi === 0) lo = 1;
    const seed = (BigInt(hi) << 32n) | BigInt(lo);
    await this.storage.put("ch:" + cid, { lo, hi, at: now });
    return text(`ok ${cid} ${seed.toString()}`);
  }

  async pruneChallenges(now) {
    const all = await this.storage.list({ prefix: "ch:" });
    if (all.size === 0) return;
    const stale = [];
    const live = [];
    for (const [key, value] of all) {
      if (!value || now - value.at > CHALLENGE_TTL_MS) stale.push(key);
      else live.push([key, value]);
    }
    if (live.length > MAX_CHALLENGES) {
      live.sort((a, b) => a[1].at - b[1].at);
      for (const [key] of live.slice(0, live.length - MAX_CHALLENGES)) stale.push(key);
    }
    for (const key of stale) await this.storage.delete(key);
  }

  async reset() {
    for (const cid of [...this.sessions.keys()]) this.dropSession(cid);
    const all = await this.storage.list({ prefix: "ch:" });
    for (const key of all.keys()) await this.storage.delete(key);
    await this.storage.delete("top");
    return text("ok reset");
  }

  async top(url) {
    let limit = Number(url.searchParams.get("limit") || "100");
    if (!Number.isFinite(limit)) limit = TOP_LIMIT;
    limit = Math.max(1, Math.min(TOP_LIMIT, Math.floor(limit)));
    const list = (await this.storage.get("top")) || [];
    let out = `count ${list.length}\ncutoff ${list.length >= TOP_LIMIT ? list[TOP_LIMIT - 1].score : 0}\n`;
    for (const e of list.slice(0, limit)) {
      out += `${e.name}|${e.score}|${e.rank}|${e.cleared ? 1 : 0}\n`;
    }
    return text(out);
  }

  async submit(request) {
    const raw = await request.text();
    if (raw.length === 0 || raw.length > MAX_BODY) return text("ERR badreq");
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return text("ERR badreq");
    }
    const cid = String(body.cid || "");
    const rec = String(body.rec || "");
    const name = cleanName(body.name);
    if (!/^[0-9a-f]{16}$/.test(cid)) return text("ERR badreq");
    if (rec.length === 0 || rec.length > MAX_BODY) return text("ERR badreq");
    const challenge = await this.storage.get("ch:" + cid);
    if (!challenge) return text("ERR expired");
    let bytes;
    try {
      const bin = atob(rec);
      if (bin.length === 0 || bin.length > MAX_TICKS) return text("ERR badreq");
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch {
      return text("ERR badreq");
    }
    this.dropSession(cid);
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      this.dropSession(oldest);
    }
    const ex = this.wasm();
    const handle = ex.gn_replay_begin(challenge.lo >>> 0, challenge.hi >>> 0);
    if (typeof handle !== "bigint" || handle === 0n) return text("ERR server", 500);
    const session = { cid, handle, bytes, total: bytes.length, off: 0, name, ptr: 0, cap: 0 };
    this.sessions.set(cid, session);
    return await this.pump(session, challenge);
  }

  async continueSession(request) {
    let body;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return text("ERR badreq");
    }
    const cid = String(body.cid || "");
    const session = this.sessions.get(cid);
    if (!session) return text("RESTART");
    const challenge = await this.storage.get("ch:" + cid);
    if (!challenge) {
      this.dropSession(cid);
      return text("ERR expired");
    }
    return await this.pump(session, challenge);
  }

  dropSession(cid) {
    const session = this.sessions.get(cid);
    if (!session) return;
    const ex = this.wasm();
    try {
      if (session.handle) ex.gn_replay_end(session.handle);
    } catch {}
    try {
      if (session.ptr) ex.blood_free(session.ptr, session.cap);
    } catch {}
    this.sessions.delete(cid);
  }

  async pump(session, challenge) {
    const ex = this.wasm();
    const total = session.total;
    if (!session.ptr) {
      const ptr = ex.blood_alloc(total, 16) >>> 0;
      if (!ptr) return text("ERR server", 500);
      session.ptr = ptr;
      session.cap = total;
      new Uint8Array(ex.memory.buffer, ptr, total).set(session.bytes);
      session.bytes = null;
    }
    const remain = total - session.off;
    if (remain > 0) {
      const res = ex.gn_replay_run(session.handle, session.ptr + session.off, remain, TICK_BATCH);
      const consumed = Number(res & 0xFFFFFFFFn);
      const over = Number((res >> 32n) & 1n);
      session.off += consumed;
      if (over !== 1 && consumed === 0) return text("ERR invalid");
      if (over !== 1 && session.off < total) return text("MORE");
    }
    return await this.finalize(session, challenge);
  }

  async finalize(session, challenge) {
    const ex = this.wasm();
    const packed = ex.gn_replay_end(session.handle);
    session.handle = 0n;
    try {
      if (session.ptr) ex.blood_free(session.ptr, session.cap);
    } catch {}
    session.ptr = 0;
    this.sessions.delete(session.cid);
    const score = Number(packed & 0xFFFFFFFFn);
    const rank = Number((packed >> 32n) & 0xFFn);
    const over = Number((packed >> 48n) & 1n);
    const cleared = Number((packed >> 49n) & 1n) === 1;
    if (over !== 1) return text("ERR invalid");
    if (score <= 0) {
      await this.storage.delete("ch:" + session.cid);
      return text("ERR notop");
    }
    const list = (await this.storage.get("top")) || [];
    let pos = list.findIndex((e) => score > e.score);
    if (pos < 0) pos = list.length;
    if (pos >= TOP_LIMIT) {
      await this.storage.delete("ch:" + session.cid);
      return text("ERR notop");
    }
    list.splice(pos, 0, { name: session.name, score, rank, cleared, at: Date.now() });
    if (list.length > TOP_LIMIT) list.length = TOP_LIMIT;
    await this.storage.put("top", list);
    await this.storage.delete("ch:" + session.cid);
    return text(`OK ${pos + 1} ${score}`);
  }
}

function renderHighscores(payload) {
  let count = 0;
  let cutoff = 0;
  const rows = [];
  for (const raw of payload.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("count ")) {
      count = Number(line.slice(6)) || 0;
    } else if (line.startsWith("cutoff ")) {
      cutoff = Number(line.slice(7)) || 0;
    } else {
      const [name, score, rank, cleared] = line.split("|");
      rows.push({ name, score: Number(score) || 0, rank: Number(rank) || 0, cleared: cleared === "1" });
    }
  }
  const body = rows.length
    ? rows
        .map((r, i) => {
          const place = i + 1;
          const cls = place === 1 ? "row row--gold" : place === 2 ? "row row--silver" : place === 3 ? "row row--bronze" : "row";
          const title = BELT_TITLES[Math.max(0, Math.min(10, r.rank))] + (r.cleared ? " · CLEARED" : "");
          return `<tr class="${cls}">
        <td class="place">${place}</td>
        <td class="name">${escapeHtml(r.name)}</td>
        <td class="score">${groupScore(r.score)}</td>
        <td class="rank">${escapeHtml(title)}</td>
      </tr>`;
        })
        .join("\n")
    : `<tr><td colspan="4" class="empty">NO SCORES YET — BE THE FIRST NINJA ON THE BOARD</td></tr>`;

  const sub =
    count > 0
      ? `${count} OF ${TOP_LIMIT} PLACES TAKEN${count >= TOP_LIMIT ? ` · CUTOFF ${groupScore(cutoff)}` : ""}`
      : "THE HUNDRED HIGHEST SCORES · VERIFIED BY REPLAY";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Top 100 - Greatest Ninja</title>
  <meta name="description" content="The hundred highest scores in Greatest Ninja, verified by server-side replay.">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <meta name="theme-color" content="#0b0a12">
  <style>
    @font-face {
      font-family: "Press Start 2P";
      font-style: normal;
      font-weight: 400;
      font-display: swap;
      src: url("/fonts/press-start-2p.woff2") format("woff2");
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #05040a; color: #f4f1e8; }
    body {
      min-height: 100vh;
      font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
      background:
        radial-gradient(1000px 500px at 50% -120px, rgba(255, 210, 74, 0.12), transparent 70%),
        radial-gradient(700px 400px at 50% 110%, rgba(255, 122, 85, 0.08), transparent 70%),
        #05040a;
      padding: 28px 16px 56px;
    }
    .wrap { max-width: 860px; margin: 0 auto; }
    .kicker {
      font-family: "Press Start 2P", monospace;
      font-size: 11px;
      letter-spacing: 2px;
      color: #f2c14e;
      text-align: center;
    }
    h1 {
      font-family: "Press Start 2P", monospace;
      font-weight: 400;
      font-size: clamp(26px, 7vw, 52px);
      letter-spacing: 2px;
      color: #ffd24a;
      text-align: center;
      margin: 14px 0 10px;
      text-shadow: 0 4px 0 #2a120c, 0 0 24px rgba(255, 210, 74, 0.35);
    }
    .sub {
      font-family: "Press Start 2P", monospace;
      font-size: 9px;
      line-height: 1.8;
      letter-spacing: 1px;
      color: rgba(244, 241, 232, 0.75);
      text-align: center;
      margin: 0 0 22px;
    }
    .board {
      border: 2px solid rgba(242, 193, 78, 0.35);
      border-radius: 10px;
      background: rgba(12, 9, 22, 0.85);
      box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5), inset 0 0 60px rgba(0, 0, 0, 0.5);
      overflow: hidden;
    }
    table { width: 100%; border-collapse: collapse; }
    thead th {
      font-family: "Press Start 2P", monospace;
      font-size: 8px;
      letter-spacing: 1px;
      color: #f2c14e;
      text-align: left;
      padding: 14px 12px;
      border-bottom: 2px solid rgba(242, 193, 78, 0.25);
      background: rgba(8, 6, 16, 0.6);
    }
    thead th.num, td.place, td.score { text-align: right; }
    td { padding: 9px 12px; font-size: 14px; border-bottom: 1px solid rgba(244, 241, 232, 0.06); }
    tbody tr:nth-child(even) { background: rgba(244, 241, 232, 0.025); }
    td.place { color: rgba(244, 241, 232, 0.5); width: 58px; font-variant-numeric: tabular-nums; }
    td.name { font-family: "Press Start 2P", monospace; font-size: 11px; letter-spacing: 1px; color: #f6efe0; word-break: break-word; }
    td.score { font-family: "Press Start 2P", monospace; font-size: 11px; color: #ffe9a8; white-space: nowrap; font-variant-numeric: tabular-nums; }
    td.rank { color: rgba(244, 241, 232, 0.62); font-size: 12px; letter-spacing: 1px; white-space: nowrap; }
    tr.row--gold td.place, tr.row--gold td.score { color: #ffd24a; }
    tr.row--gold td.name { color: #ffd24a; }
    tr.row--silver td.place { color: #d9dee8; }
    tr.row--bronze td.place { color: #e0a070; }
    td.empty { text-align: center; padding: 46px 16px; font-family: "Press Start 2P", monospace; font-size: 10px; line-height: 1.8; color: rgba(244, 241, 232, 0.6); }
    .foot { display: flex; justify-content: center; gap: 14px; margin-top: 26px; flex-wrap: wrap; }
    .btn {
      font-family: "Press Start 2P", monospace;
      font-size: 11px;
      letter-spacing: 1px;
      text-decoration: none;
      color: #140c14;
      background: #ffd24a;
      padding: 14px 18px;
      border-radius: 8px;
      box-shadow: 0 4px 0 #8a5a12;
    }
    .btn--ghost { background: transparent; color: #f4f1e8; border: 2px solid rgba(244, 241, 232, 0.35); box-shadow: none; }
    .note { text-align: center; margin-top: 18px; font-size: 12px; color: rgba(244, 241, 232, 0.45); }
    @media (max-width: 560px) {
      td.rank, th.col-rank { display: none; }
      td { font-size: 13px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="kicker">GREATEST NINJA</div>
    <h1>TOP 100</h1>
    <p class="sub">${escapeHtml(sub)}</p>
    <div class="board">
      <table>
        <thead>
          <tr>
            <th class="num">#</th>
            <th>NAME</th>
            <th class="num">SCORE</th>
            <th class="col-rank">RANK</th>
          </tr>
        </thead>
        <tbody>
      ${body}
        </tbody>
      </table>
    </div>
    <div class="foot">
      <a class="btn" href="/">PLAY GREATEST NINJA</a>
    </div>
    <p class="note">Every score on this board is re-simulated from the player's inputs on the server before it is accepted.</p>
  </div>
</body>
</html>
`;
}
