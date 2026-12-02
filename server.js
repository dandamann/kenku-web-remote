import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Fastify from "fastify";
import fastifyStatic from "@fastify/static";

import { createActivityStore, newEvent } from "./lib/activity.js";
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  authorizeUrl,
  cookieHeader,
  exchangeCode,
  identify,
  loadAuthConfig,
  newState,
  readCookie,
  signSession,
  verifySession,
} from "./lib/auth.js";
import { repairOpusTimestamps } from "./lib/opus.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Where Kenku FM's remote server lives. In Portainer this must point at the
// machine running Kenku, e.g. http://192.168.1.20:3333. host.docker.internal
// works on Docker Desktop; on Linux see docker-compose.yml's extra_hosts.
const KENKU_URL = (process.env.KENKU_URL || "http://host.docker.internal:3333").replace(/\/+$/, "");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";

// Optional comma-separated soundboard titles to show (case-insensitive). Unset
// or empty shows every soundboard.
const ONLY_BOARDS = (process.env.SOUNDBOARDS || "")
  .split(",")
  .map((t) => t.trim().toLowerCase())
  .filter(Boolean);

// Optional local playback ("preview") of sounds in the browser. Kenku reports
// file:// paths from its own machine, so SOUNDS_PREFIX is the folder as Kenku
// sees it (e.g. /home/me/Music/Sounds) and SOUNDS_DIR is where that same folder
// is mounted in this container. Leave SOUNDS_PREFIX unset to disable previews.
// It may list several comma-separated names for that one folder, because Kenku
// can report both a symlinked path and its target (/home vs /var/home).
const SOUNDS_PREFIXES = (process.env.SOUNDS_PREFIX || "")
  .split(",")
  .map((p) => p.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const SOUNDS_DIR = process.env.SOUNDS_DIR || "/sounds";

// Optional address of the Bardic Inspiration app, linked from a bottom bar.
const BARDIC_URL = /^https?:\/\//i.test(process.env.BARDIC_URL || "") ? process.env.BARDIC_URL : null;

let auth;
try {
  auth = loadAuthConfig();
} catch (err) {
  console.error(`Configuration error: ${err.message}`);
  process.exit(1);
}

const fastify = Fastify({ logger: true });
const activity = createActivityStore();

// Who is logged in (null if nobody, or if login isn't set up).
function sessionOf(req) {
  return auth.enabled ? verifySession(readCookie(req.headers.cookie, SESSION_COOKIE), auth.secret) : null;
}

// With REQUIRE_LOGIN, the soundboard itself needs a login. The page, the overlay
// and /api/activity stay public: the page has to be able to show the login button,
// and OBS can't log in.
fastify.addHook("onRequest", async (req, reply) => {
  const path = req.url.split("?")[0];
  const protectedPath = path.startsWith("/api/soundboard") || path.startsWith("/api/audio");
  if (auth.required && protectedPath && !sessionOf(req)) {
    return reply.status(401).send({ message: "Log in with Discord to use the soundboard." });
  }
});
fastify.register(fastifyStatic, {
  root: path.join(__dirname, "public"),
});

// Talk to Kenku, translating any connection failure into a clean 502 so the
// browser never has to distinguish "network died" from "bad JSON".
async function kenku(pathname, init) {
  let res;
  try {
    res = await fetch(`${KENKU_URL}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
      signal: AbortSignal.timeout(6000),
    });
  } catch (err) {
    return {
      status: 502,
      body: {
        error: "Unreachable",
        message: `Could not reach Kenku FM at ${KENKU_URL}. Is Kenku running with the remote enabled and bound to 0.0.0.0?`,
        detail: String(err?.cause?.code || err?.name || err),
      },
    };
  }
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  return { status: res.status, body };
}

fastify.get("/api/config", async () => ({
  previews: SOUNDS_PREFIXES.length > 0,
  bardicUrl: BARDIC_URL,
}));

// ---- Discord login ----

const authCookie = (name, value, maxAge) => cookieHeader(name, value, { maxAge, secure: auth.secureCookies });

fastify.get("/api/me", async (req, reply) => {
  reply.header("cache-control", "no-store");
  const session = sessionOf(req);
  return {
    login: { enabled: auth.enabled, required: auth.required, members: Boolean(auth.guildId) },
    user: session ? { name: session.name, avatar: session.avatar } : null,
  };
});

if (auth.enabled) {
  fastify.get("/auth/discord", async (_req, reply) => {
    const state = newState();
    return reply
      .header("set-cookie", authCookie(STATE_COOKIE, state, 600))
      .redirect(authorizeUrl(auth, state));
  });

  fastify.get("/auth/discord/callback", async (req, reply) => {
    // Always ends back on the main page, with ?login=<reason> when it didn't work.
    const done = (reason, session) => {
      const cookies = [authCookie(STATE_COOKIE, "", 0)];
      if (session) cookies.push(authCookie(SESSION_COOKIE, session, auth.sessionSeconds));
      return reply.header("set-cookie", cookies).redirect(reason ? `/?login=${reason}` : "/");
    };
    const { code, state, error } = req.query;
    const expected = readCookie(req.headers.cookie, STATE_COOKIE);
    if (!expected || state !== expected) return done("state"); // not a login we started
    if (error || typeof code !== "string") return done("denied");
    try {
      const user = await identify(auth, await exchangeCode(auth, code));
      if (!user) return done("notmember");
      const exp = Math.floor(Date.now() / 1000) + auth.sessionSeconds;
      return done(null, signSession({ ...user, exp }, auth.secret));
    } catch (err) {
      req.log.error(err, "Discord login failed");
      return done("error");
    }
  });

  // POST, so another website can't log people out with a link.
  fastify.post("/auth/logout", async (_req, reply) =>
    reply.header("set-cookie", authCookie(SESSION_COOKIE, "", 0)).send({ ok: true }),
  );
}

fastify.get("/api/soundboard", async (_req, reply) => {
  const { status, body } = await kenku("/v1/soundboard");
  if (ONLY_BOARDS.length && Array.isArray(body.soundboards)) {
    body.soundboards = body.soundboards.filter((b) =>
      ONLY_BOARDS.includes(String(b.title || "").trim().toLowerCase()),
    );
  }
  reply.status(status).send(body);
});

fastify.get("/api/soundboard/playback", async (_req, reply) => {
  const { status, body } = await kenku("/v1/soundboard/playback");
  reply.status(status).send(body);
});

// Sound titles for the activity overlay, looked up on the server so a client
// can't make up what was played. Cached briefly; a failed lookup is not fatal.
let titleCache = { at: 0, titles: new Map() };
async function soundTitle(id) {
  if (Date.now() - titleCache.at > 10_000) {
    const { status, body } = await kenku("/v1/soundboard");
    if (status === 200 && Array.isArray(body.sounds)) {
      titleCache = { at: Date.now(), titles: new Map(body.sounds.map((s) => [s.id, s.title])) };
    }
  }
  return titleCache.titles.get(id);
}

async function recordPlay(id, who, avatar) {
  await activity.add(newEvent(who, await soundTitle(id), Date.now(), avatar));
}

fastify.put("/api/soundboard/play", async (req, reply) => {
  const { status, body } = await kenku("/v1/soundboard/play", {
    method: "PUT",
    body: JSON.stringify({ id: req.body?.id }),
  });
  // Only plays that Kenku accepted count. Recording happens after the reply is
  // queued, so a slow or broken store never delays a sound.
  if (status < 300) {
    // A Discord login decides the name. The typed name is only for when nobody is logged in.
    const session = sessionOf(req);
    recordPlay(req.body?.id, session ? session.name : req.body?.who, session?.avatar).catch((err) => req.log.error(err, "could not record play"));
  }
  reply.status(status).send(body);
});

// Recent plays, newest first, for the /embed overlay. "now" is the server's clock,
// so the overlay can age events without trusting the viewer's clock.
fastify.get("/api/activity", async (req, reply) => {
  try {
    const events = await activity.recent();
    reply.header("cache-control", "no-store");
    return { now: Date.now(), events: events.slice(0, 10) };
  } catch (err) {
    req.log.error(err, "could not read activity");
    return reply.status(503).send({ message: "Activity is unavailable." });
  }
});

fastify.get("/embed", (_req, reply) => reply.sendFile("embed.html"));

fastify.put("/api/soundboard/stop", async (req, reply) => {
  const { status, body } = await kenku("/v1/soundboard/stop", {
    method: "PUT",
    body: JSON.stringify({ id: req.body?.id }),
  });
  reply.status(status).send(body);
});

// A repaired copy of an Ogg Opus file with broken timestamps, held in memory; the
// file on disk is never changed. Null means "serve the original", including when
// it can't be read, so sendFile reports that the usual way.
const MAX_REPAIR_BYTES = 20 * 1024 * 1024;
async function readRepaired(file) {
  try {
    if ((await fs.stat(file)).size > MAX_REPAIR_BYTES) return null;
    return repairOpusTimestamps(await fs.readFile(file));
  } catch {
    return null;
  }
}

// Send a buffer, honouring a single byte range (Safari needs this for media).
function sendBuffer(req, reply, data) {
  reply.header("accept-ranges", "bytes");
  const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (!match || (!match[1] && !match[2])) return reply.send(data);

  const start = match[1] ? Number(match[1]) : Math.max(0, data.length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1;
  if (start > end) {
    return reply.status(416).header("content-range", `bytes */${data.length}`).send();
  }
  return reply
    .status(206)
    .header("content-range", `bytes ${start}-${end}/${data.length}`)
    .send(data.subarray(start, end + 1));
}

// Stream a sound's audio file for in-browser preview. The browser only sends a
// sound id; the path comes from Kenku's own list and must sit under
// SOUNDS_PREFIX, so no client-supplied path ever touches the filesystem.
fastify.get("/api/audio/:id", async (req, reply) => {
  if (!SOUNDS_PREFIXES.length) return reply.status(404).send({ message: "Previews are not enabled." });

  const { status, body } = await kenku("/v1/soundboard");
  if (status !== 200) return reply.status(status).send(body);

  const sound = (body.sounds || []).find((s) => s.id === req.params.id);
  if (!sound) return reply.status(404).send({ message: "Unknown sound." });

  let file;
  try {
    file = fileURLToPath(sound.url);
  } catch {
    return reply.status(404).send({ message: "That sound is not a local file." });
  }
  const prefix = SOUNDS_PREFIXES.map((p) => `${p}${path.sep}`).find((p) => file.startsWith(p));
  if (!prefix) {
    return reply.status(404).send({ message: "That sound is outside SOUNDS_PREFIX." });
  }
  const relative = file.slice(prefix.length);

  if (/\.(ogg|opus)$/i.test(relative)) {
    const repaired = await readRepaired(path.join(SOUNDS_DIR, relative));
    if (repaired) return sendBuffer(req, reply.type("audio/ogg"), repaired);
  }
  return reply.sendFile(relative, SOUNDS_DIR);
});

fastify.listen({ port: PORT, host: HOST }, (err, address) => {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  fastify.log.info(`kenku-web-remote serving on ${address}, proxying to ${KENKU_URL} (activity stored in ${activity.kind}, Discord login ${auth.enabled ? (auth.required ? "required" : "optional") : "off"})`);
});
