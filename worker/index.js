import GAME_WASM from "./game.wasm";

const TOP_LIMIT = 100;
const CHALLENGE_TTL_MS = 2 * 60 * 60 * 1000;
// Pending challenges are capped per sweep; the cap is an abuse guard, not a budget,
// so it is well above a busy day's burst of runs.
const MAX_CHALLENGES = 2000;
// Stale challenges are swept by an alarm rather than on every /api/start, so
// starting a run stays O(1) in storage work however many runs are pending.
const PRUNE_EVERY_MS = 10 * 60 * 1000;
const MAX_TICKS = 300000;
const MAX_BODY = 500000;
// Ticks replayed per request. Workers Free allows 10 ms CPU per invocation; the wasm
// replay costs ~0.4 us per tick, so 6000 ticks is ~2-3 ms CPU and the client asks
// for the next slice via /api/continue.
const TICK_BATCH = 6000;
const MAX_SESSIONS = 8;
const DUEL_ID_RE = /^[0-9a-f]{16}$/;
const DUEL_TTL_MS = 60 * 60 * 1000;
const STATS_KEY = "stats";
const STATS_DAYS = 31;

const BELT_TITLES = [
  "WHITE BELT", "YELLOW BELT", "ORANGE BELT", "GREEN BELT", "BLUE BELT",
  "PURPLE BELT", "BROWN BELT", "RED BELT", "BLACK BELT", "10TH DAN", "10TH DAN",
];

const text = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

function upperChar(ch) {
  const up = ch.toUpperCase();
  return [...up].length === 1 ? up : ch;
}

function cleanName(raw) {
  let out = "";
  let n = 0;
  for (const ch of String(raw ?? "").trim()) {
    if (n >= 12) break;
    if (/^[\p{L}\p{N}]$/u.test(ch) || ch === " " || ch === "_" || ch === "-" || ch === ".") {
      out += upperChar(ch);
      n++;
    }
  }
  out = out.trimEnd();
  return out.length ? out : "NINJA";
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

function cleanVer(raw) {
  let out = "";
  for (const ch of String(raw ?? "").trim()) {
    if (out.length >= 20) break;
    if (/^[A-Za-z0-9._-]$/.test(ch)) out += ch;
  }
  return out.length ? out : "unknown";
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/// Seconds until the daily Cloudflare allowances reset (00:00 UTC).
function secondsUntilReset(now) {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  return Math.max(1, Math.ceil((next - now) / 1000));
}

async function bumpGlobalStat(env, kind, ver) {
  try {
    const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
    await stub.fetch(
      new Request("https://leaderboard.internal/api/stat", {
        method: "POST",
        body: JSON.stringify({ kind, v: cleanVer(ver) }),
      }),
    );
  } catch {}
}

/// Serves the static outage page (a free, unlimited asset, served at /outage) with 503 and Retry-After seconds.
async function outageResponse(env, url, status = 503) {
  const secs = secondsUntilReset(Date.now());
  for (const target of ["/outage", "/outage.html"]) {
    let page;
    try {
      page = await env.ASSETS.fetch(new Request(new URL(target, url).toString(), { method: "GET" }));
    } catch {
      continue;
    }
    if (page.ok) {
      return new Response(await page.text(), {
        status,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "retry-after": String(secs),
        },
      });
    }
  }
  return new Response("ERR quota " + secs, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "retry-after": String(secs) },
  });
}

async function duelNew(request, env, url) {
  let body;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return text("ERR badreq");
  }
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("duel:" + id));
  let res;
  try {
    res = await stub.fetch(
      new Request("https://duel.internal/api/duel/init", {
        method: "POST",
        body: JSON.stringify({ id, name: cleanName(body && body.name) }),
      }),
    );
  } catch {
    return text("ERR quota " + secondsUntilReset(Date.now()), 503);
  }
  if (res.status !== 200) return text("ERR server", 500);
  await bumpGlobalStat(env, "duels", url.searchParams.get("v"));
  return text(`ok ${id} ${url.origin}`);
}

async function duelWsRoute(request, env, url) {
  const id = url.searchParams.get("id") || "";
  if (!DUEL_ID_RE.test(id)) return text("ERR badreq", 400);
  if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") return text("ERR upgrade", 400);
  const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("duel:" + id));
  try {
    return await stub.fetch(request);
  } catch {
    return text("ERR quota " + secondsUntilReset(Date.now()), 503);
  }
}

async function duelPage(env, url) {
  const rest = url.pathname.slice("/duel".length).replace(/^\/+/, "").replace(/\/+$/, "");
  let state;
  if (rest === "") state = "duel:new";
  else if (DUEL_ID_RE.test(rest)) state = "duel:" + rest;
  else {
    const nf = await env.ASSETS.fetch(new Request(new URL("/404.html", url).toString(), { method: "GET" }));
    return new Response(nf.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const page = await env.ASSETS.fetch(new Request(new URL("/index.html", url).toString(), { method: "GET" }));
  if (!page.ok) return page;
  let html = (await page.text()).replace('data-bw-island="game"', `data-bw-island="game" data-bw-state="${state}"`);
  if (state === "duel:new") {
    html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url.origin}/duel">`);
  } else {
    html = html.replace(/<meta name="robots" content="[^"]*">/, `<meta name="robots" content="noindex">`);
  }
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.protocol === "http:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      const host = url.hostname === "greatest.ninja" || url.hostname === "www.greatest.ninja" || url.hostname === "www.the.greatest.ninja" ? "the.greatest.ninja" : url.hostname;
      return Response.redirect(`https://${host}${url.pathname}${url.search}`, 301);
    }
    if (url.hostname === "greatest.ninja" || url.hostname === "www.greatest.ninja" || url.hostname === "www.the.greatest.ninja") {
      return Response.redirect(new URL(url.pathname + url.search, "https://the.greatest.ninja").toString(), 301);
    }
    if (path === "/api/duel/new" || path === "/api/duel/ws") {
      if (path === "/api/duel/new" && request.method === "POST") return await duelNew(request, env, url);
      return await duelWsRoute(request, env, url);
    }
    if (path === "/duel" || path === "/duel/" || path.startsWith("/duel/")) return await duelPage(env, url);
    if (path === "/api/start" || path === "/api/submit" || path === "/api/continue" || path === "/api/top" || path === "/api/ping") {
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      try {
        return await stub.fetch(request);
      } catch {
        return text("ERR quota " + secondsUntilReset(Date.now()), 503);
      }
    }
    if (path === "/api/reset" && request.method === "POST") {
      const key = env.ADMIN_KEY;
      if (!key || request.headers.get("x-admin-key") !== key) return text("ERR notfound", 404);
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      try {
        return await stub.fetch(request);
      } catch {
        return text("ERR quota " + secondsUntilReset(Date.now()), 503);
      }
    }
    if (path === "/api/admin/board" && request.method === "POST") {
      const key = env.ADMIN_KEY;
      if (!key || request.headers.get("x-admin-key") !== key) return text("ERR notfound", 404);
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      try {
        return await stub.fetch(request);
      } catch {
        return text("ERR quota " + secondsUntilReset(Date.now()), 503);
      }
    }
    if (path === "/stats" || path === "/stats/") {
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      try {
        return await stub.fetch(new Request("https://leaderboard.internal/api/stats"));
      } catch {
        return text("ERR quota " + secondsUntilReset(Date.now()), 503);
      }
    }
    if (path === "/highscores" || path === "/highscores/") {
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      let res;
      try {
        res = await stub.fetch(new Request("https://leaderboard.internal/api/top?limit=100"));
      } catch {
        return await outageResponse(env, url, 503);
      }
      if (!res.ok) return await outageResponse(env, url, 503);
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
    this.room = null;
    this._sockets = null;
    this.rl = new Map();
    this.topCache = null;
    this.statsCache = null;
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
    // Errors (including Cloudflare allowance failures) propagate to the Worker, which
    // answers with the outage page / ERR quota instead of a bare 500.
    if (path === "/api/start" && request.method === "POST") return await this.start(url);
    if (path === "/api/top") return await this.top(url);
    if (path === "/api/ping" && request.method === "POST") return await this.ping(request);
    if (path === "/api/stat" && request.method === "POST") return await this.statEvent(request);
    if (path === "/api/stats") return await this.stats();
    if (path === "/api/submit" && request.method === "POST") return await this.submit(request);
    if (path === "/api/continue" && request.method === "POST") return await this.continueSession(request);
    if (path === "/api/reset" && request.method === "POST") return await this.reset();
    if (path === "/api/admin/board" && request.method === "POST") return await this.adminBoard(request);
    if (path === "/api/duel/init" && request.method === "POST") return await this.duelInit(request);
    if (path === "/api/duel/ws") return await this.duelWs(request);
    return text("ERR notfound", 404);
  }

  async duelInit(request) {
    let body;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return text("ERR badreq");
    }
    const id = String(body.id || "");
    if (!DUEL_ID_RE.test(id)) return text("ERR badreq");
    const rand = crypto.getRandomValues(new Uint8Array(8));
    const lo = (rand[0] | (rand[1] << 8) | (rand[2] << 16) | (rand[3] << 24)) >>> 0;
    const hi = (rand[4] | (rand[5] << 8) | (rand[6] << 16) | (rand[7] << 24)) >>> 0;
    const hostName = cleanName(body.name);
    const room = this.makeRoom({ id, hostName, lo, hi, at: Date.now() });
    await this.duelSave(room);
    await this.storage.setAlarm(Date.now() + DUEL_TTL_MS);
    this.room = room;
    return text("ok " + id);
  }

  makeRoom(stored) {
    const names = stored.names || {};
    const hello = stored.hello || {};
    const done = stored.done || {};
    const taken = stored.taken || {};
    return {
      id: stored.id,
      hostName: stored.hostName || "",
      lo: stored.lo,
      hi: stored.hi,
      at: stored.at,
      names: { p: names.p || stored.hostName || "", o: names.o || "" },
      hello: { p: !!hello.p, o: !!hello.o },
      done: { p: !!done.p, o: !!done.o },
      taken: { p: !!taken.p, o: !!taken.o },
      paired: !!stored.paired,
      closed: false,
    };
  }

  async duelSave(room) {
    await this.storage.put("room", {
      id: room.id,
      hostName: room.hostName,
      lo: room.lo,
      hi: room.hi,
      at: room.at,
      names: { p: room.names.p, o: room.names.o },
      hello: { p: room.hello.p, o: room.hello.o },
      done: { p: room.done.p, o: room.done.o },
      taken: { p: room.taken.p, o: room.taken.o },
      paired: !!room.paired,
    });
  }

  async duelRoom() {
    if (this.room) return this.room;
    const stored = await this.storage.get("room");
    if (!stored) return null;
    this.room = this.makeRoom(stored);
    return this.room;
  }

  roleOf(ws) {
    try {
      const att = ws.deserializeAttachment();
      return att && (att.role === "o" ? "o" : att.role === "p" ? "p" : null);
    } catch {
      return null;
    }
  }

  duelSockets() {
    if (!this._sockets) {
      const m = { p: null, o: null };
      for (const ws of this.state.getWebSockets()) {
        const r = this.roleOf(ws);
        if (r && !m[r]) m[r] = ws;
      }
      this._sockets = m;
    }
    return this._sockets;
  }

  duelSend(ws, s) {
    if (!ws) return;
    try {
      ws.send(s);
    } catch {}
  }

  rateOk(ws) {
    const now = Date.now();
    let c = this.rl.get(ws);
    if (!c || now - c.t > 1000) {
      c = { t: now, n: 0 };
      this.rl.set(ws, c);
    }
    c.n++;
    if (this.rl.size > 32) this.rl.clear();
    return c.n <= 240;
  }

  async duelMaybeGo(room) {
    if (room.closed || room.paired) return;
    const socks = this.duelSockets();
    if (!(socks.p && socks.o && room.hello.p && room.hello.o)) return;
    room.paired = true;
    room.done = { p: false, o: false };
    await this.duelSave(room);
    const seed = ((BigInt(room.hi >>> 0) << 32n) | BigInt(room.lo >>> 0)).toString();
    const go = `go ${seed}|${room.names.p}|${room.names.o}`;
    for (const r of ["p", "o"]) this.duelSend(this.duelSockets()[r], go);
  }

  async duelWipe(room) {
    if (!room || room.closed) return;
    room.closed = true;
    const socks = this.duelSockets();
    this._sockets = null;
    if (this.room === room) this.room = null;
    for (const r of ["p", "o"]) {
      const ws = socks[r];
      socks[r] = null;
      if (ws) {
        try {
          ws.close(1000, "done");
        } catch {}
      }
    }
    try {
      await this.storage.deleteAlarm();
    } catch {}
    await this.storage.deleteAll();
  }

  async duelWs(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get("role") === "o" ? "o" : "p";
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") return text("ERR upgrade", 400);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const room = await this.duelRoom();
    this.state.acceptWebSocket(server);
    if (!room || room.closed) {
      try {
        server.send("gone");
        server.close(4004, "duel gone");
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }
    // One seat per role: once a player has joined a seat (or the room is already paired)
    // every later connection is refused, so a shared link can never be hijacked by a third player.
    // The attachment is set only after the check, so a refused socket never looks like a seat.
    const socks = this.duelSockets();
    if (room.paired || room.taken[role] || socks[role]) {
      try {
        server.send("full");
        server.close(4003, "duel full");
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }
    try {
      server.serializeAttachment({ role });
    } catch {}
    socks[role] = server;
    // A first connect needs no write: the stored room already holds the reset flags.
    const dirty = room.hello[role] || room.done[role] || room.paired;
    room.hello[role] = false;
    room.paired = false;
    room.done[role] = false;
    if (dirty) await this.duelSave(room);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const role = this.roleOf(ws);
    if (!role) return;
    const msg = typeof message === "string" ? message : "";
    if (msg.length === 0 || msg.length > 160) return;
    if (!this.rateOk(ws)) {
      try {
        ws.close(4008, "slow down");
      } catch {}
      return;
    }
    const room = await this.duelRoom();
    if (!room || room.closed) {
      try {
        ws.close(4004, "duel gone");
      } catch {}
      return;
    }
    const socks = this.duelSockets();
    if (socks[role] !== ws) return;
    const other = role === "p" ? "o" : "p";
    if (msg.startsWith("hi ")) {
      room.names[role] = cleanName(msg.slice(3));
      room.hello[role] = true;
      room.taken[role] = true;
      // The second hello saves once, together with the paired flag, inside duelMaybeGo.
      if (!room.paired && socks.p && socks.o && room.hello.p && room.hello.o) await this.duelMaybeGo(room);
      else await this.duelSave(room);
      return;
    }
    if (msg.startsWith("ping ")) {
      this.duelSend(ws, "pong " + msg.slice(5));
      return;
    }
    if (msg === "bye") {
      await this.duelDrop(ws);
      return;
    }
    if (msg === "done") {
      room.done[role] = true;
      this.duelSend(socks[other], "done");
      if (room.done.p && room.done.o) {
        await this.duelWipe(room);
        return;
      }
      await this.duelSave(room);
      return;
    }
    if (room.paired) this.duelSend(socks[other], msg);
  }

  async webSocketClose(ws, code, reason, wasClean) {
    await this.duelDrop(ws);
  }

  async webSocketError(ws, error) {
    await this.duelDrop(ws);
  }

  async duelDrop(ws) {
    const role = this.roleOf(ws);
    if (!role) return;
    this.rl.delete(ws);
    const socks = this.duelSockets();
    if (socks[role] !== ws) return;
    socks[role] = null;
    const room = await this.duelRoom();
    if (!room || room.closed) return;
    const other = role === "p" ? "o" : "p";
    room.hello[role] = false;
    room.paired = false;
    room.done[role] = false;
    this.duelSend(socks[other], "peer-left");
    if (!socks.p && !socks.o) await this.duelWipe(room);
    else await this.duelSave(room);
  }

  async alarm() {
    const room = await this.duelRoom();
    if (room) {
      await this.duelWipe(room);
      return;
    }
    const now = Date.now();
    const left = await this.pruneChallenges(now);
    if (left > 0) await this.storage.setAlarm(now + PRUNE_EVERY_MS);
  }

  async start(url) {
    const now = Date.now();
    const ver = cleanVer(url ? url.searchParams.get("v") : "");
    const rand = crypto.getRandomValues(new Uint8Array(16));
    const cid = hex(rand.subarray(0, 8));
    let lo = (rand[8] | (rand[9] << 8) | (rand[10] << 16) | (rand[11] << 24)) >>> 0;
    const hi = (rand[12] | (rand[13] << 8) | (rand[14] << 16) | (rand[15] << 24)) >>> 0;
    if (lo === 0 && hi === 0) lo = 1;
    const seed = (BigInt(hi) << 32n) | BigInt(lo);
    await this.storage.put("ch:" + cid, { lo, hi, at: now });
    const alarm = await this.storage.getAlarm();
    if (alarm === null) await this.storage.setAlarm(now + PRUNE_EVERY_MS);
    await this.bumpStat("plays", ver);
    return text(`ok ${cid} ${seed.toString()}`);
  }

  /// Deletes expired challenges (and the oldest ones over MAX_CHALLENGES); returns how many live rows remain.
  async pruneChallenges(now) {
    const all = await this.storage.list({ prefix: "ch:" });
    if (all.size === 0) return 0;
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
    return Math.min(live.length, MAX_CHALLENGES);
  }

  async reset() {
    for (const cid of [...this.sessions.keys()]) this.dropSession(cid);
    const all = await this.storage.list({ prefix: "ch:" });
    for (const key of all.keys()) await this.storage.delete(key);
    await this.storage.delete("top");
    this.topCache = null;
    return text("ok reset");
  }

  async readStats() {
    if (!this.statsCache) {
      this.statsCache = (await this.storage.get(STATS_KEY)) || {
        since: Date.now(),
        visits: 0,
        plays: 0,
        duels: 0,
        versions: {},
        days: {},
      };
    }
    return this.statsCache;
  }

  /// Bumps a traffic counter: visits = game page loads, plays = runs started, duels = links created.
  async bumpStat(kind, ver) {
    const st = await this.readStats();
    const now = Date.now();
    const v = cleanVer(ver);
    const day = utcDay(now);
    st[kind] = (st[kind] || 0) + 1;
    if (!st.versions[v]) st.versions[v] = { visits: 0, plays: 0, duels: 0 };
    st.versions[v][kind] = (st.versions[v][kind] || 0) + 1;
    if (!st.days[day]) st.days[day] = { visits: 0, plays: 0, duels: 0 };
    st.days[day][kind] = (st.days[day][kind] || 0) + 1;
    const days = Object.keys(st.days).sort();
    while (days.length > STATS_DAYS) delete st.days[days.shift()];
    await this.storage.put(STATS_KEY, st);
    console.log("gn " + kind + " v=" + v + " " + day);
  }

  async ping(request) {
    const ver = cleanVer((await request.text()).slice(0, 40));
    await this.bumpStat("visits", ver);
    return text("ok");
  }

  async statEvent(request) {
    let body;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return text("ERR badreq");
    }
    if (String(body.kind || "") !== "duels") return text("ERR badreq");
    await this.bumpStat("duels", body.v);
    return text("ok");
  }

  async stats() {
    const st = await this.readStats();
    const now = Date.now();
    const total = (x) => (x.visits || 0) + (x.plays || 0) + (x.duels || 0);
    let out = "";
    out += `since ${new Date(st.since).toISOString()}\n`;
    out += `visits ${st.visits || 0}\n`;
    out += `plays ${st.plays || 0}\n`;
    out += `duels ${st.duels || 0}\n`;
    out += `reset_in ${secondsUntilReset(now)}\n`;
    out += "versions:\n";
    for (const v of Object.keys(st.versions).sort((a, b) => total(st.versions[b]) - total(st.versions[a]))) {
      const x = st.versions[v];
      out += `  ${v} visits=${x.visits || 0} plays=${x.plays || 0} duels=${x.duels || 0}\n`;
    }
    out += "days:\n";
    for (const d of Object.keys(st.days).sort().reverse()) {
      const x = st.days[d];
      out += `  ${d} visits=${x.visits || 0} plays=${x.plays || 0} duels=${x.duels || 0}\n`;
    }
    return text(out);
  }

  async adminBoard(request) {
    let body;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return text("ERR badreq");
    }
    const removeNames = Array.isArray(body.remove) ? body.remove : null;
    const renameList = Array.isArray(body.rename) ? body.rename : null;
    if (!removeNames && !renameList) return text("ERR badreq");
    const remove = new Set((removeNames || []).map((s) => cleanName(s)));
    const rename = new Map();
    for (const r of renameList || []) {
      if (r && typeof r.from === "string" && typeof r.to === "string") rename.set(cleanName(r.from), cleanName(r.to));
    }
    const list = (await this.readTop()).slice();
    const kept = [];
    let changed = 0;
    for (const e of list) {
      if (remove.has(e.name)) {
        changed++;
        continue;
      }
      const next = rename.get(e.name);
      if (next) {
        e.name = next;
        changed++;
      }
      kept.push(e);
    }
    await this.storage.put("top", kept);
    this.topCache = kept;
    return text(`ok ${changed}`);
  }

  /// The board list is small and read on every title load / leaderboard view, so keep it in
  /// instance memory and refresh the cache only on writes.
  async readTop() {
    if (!this.topCache) this.topCache = (await this.storage.get("top")) || [];
    return this.topCache;
  }

  async top(url) {
    let limit = Number(url.searchParams.get("limit") || "100");
    if (!Number.isFinite(limit)) limit = TOP_LIMIT;
    limit = Math.max(1, Math.min(TOP_LIMIT, Math.floor(limit)));
    const list = await this.readTop();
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
    if (!challenge || Date.now() - challenge.at > CHALLENGE_TTL_MS) return text("ERR expired");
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
    const session = { cid, handle, bytes, total: bytes.length, off: 0, name, ptr: 0, cap: 0, challenge };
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
    const challenge = session.challenge;
    if (!challenge || Date.now() - challenge.at > CHALLENGE_TTL_MS) {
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
    const list = (await this.readTop()).slice();
    let pos = list.findIndex((e) => score > e.score);
    if (pos < 0) pos = list.length;
    if (pos >= TOP_LIMIT) {
      await this.storage.delete("ch:" + session.cid);
      return text("ERR notop");
    }
    list.splice(pos, 0, { name: session.name, score, rank, cleared, at: Date.now() });
    if (list.length > TOP_LIMIT) list.length = TOP_LIMIT;
    await this.storage.put("top", list);
    this.topCache = list;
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
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>Top 100 high scores - The Greatest Ninja</title>
  <meta name="description" content="The 100 highest scores in The Greatest Ninja, the free old-school ninja fighting game for the browser. Every score was played for real and verified by server-side replay.">
  <meta name="robots" content="index, follow">
  <meta name="author" content="Soren Juul">
  <link rel="canonical" href="https://the.greatest.ninja/highscores">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <meta name="theme-color" content="#0b0a12">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="The Greatest Ninja">
  <meta property="og:title" content="Top 100 high scores - The Greatest Ninja">
  <meta property="og:description" content="The 100 highest scores in The Greatest Ninja, the free old-school ninja fighting game for the browser.">
  <meta property="og:url" content="https://the.greatest.ninja/highscores">
  <meta property="og:image" content="https://the.greatest.ninja/og-image.png">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="The Greatest Ninja logo: a masked ninja head with a white headband on a gold-rimmed badge">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="Top 100 high scores - The Greatest Ninja">
  <meta name="twitter:description" content="The 100 highest scores in The Greatest Ninja, the free old-school ninja fighting game for the browser.">
  <meta name="twitter:image" content="https://the.greatest.ninja/og-image.png">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"CollectionPage","name":"The Greatest Ninja - Top 100 high scores","url":"https://the.greatest.ninja/highscores","description":"The 100 highest scores in The Greatest Ninja, verified by server-side replay.","isPartOf":{"@type":"WebSite","name":"The Greatest Ninja","url":"https://the.greatest.ninja/"},"author":{"@type":"Person","name":"Soren Juul","url":"https://github.com/sorenjuul"}}</script>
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
    .made { max-width: 620px; margin: 18px auto 0; text-align: center; font-size: 12px; line-height: 1.7; color: #8b8272; }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
    @media (max-width: 560px) {
      td.rank, th.col-rank { display: none; }
      td { font-size: 13px; }
    }
    @media (max-width: 400px) {
      body { padding: 20px 10px 40px; }
      thead th { padding: 10px 8px; }
      td { padding: 8px 8px; }
      td.place { width: 38px; }
      td.name, td.score { font-size: 9px; }
      .btn { font-size: 9px; padding: 12px 10px; }
      .foot { gap: 10px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="kicker">THE GREATEST NINJA</div>
    <h1>TOP 100</h1>
    <p class="sub">${escapeHtml(sub)}</p>
    <div class="board">
      <table>
        <caption class="sr-only">Top 100 The Greatest Ninja high scores</caption>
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
    <footer class="foot">
      <a class="btn" href="/">PLAY THE GREATEST NINJA</a>
      <a class="btn btn--ghost" href="https://github.com/sorenjuul" target="_blank" rel="noopener">DEVELOPED BY SOREN JUUL</a>
    </footer>
    <p class="made">The Greatest Ninja is a free old-school ninja fighting game for the browser.</p>
  </div>
</body>
</html>
`;
}
