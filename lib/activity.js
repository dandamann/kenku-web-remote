// Recent soundboard plays ("who played what") for the stream overlay.
// Held in memory, or in Upstash Redis when its REST variables are set.
import { randomUUID } from "node:crypto";

export const MAX_EVENTS = 20;
const EXPIRE_SECONDS = 3600; // plays are only interesting for a moment
const READ_CACHE_MS = 1000; // several overlays polling share one Redis read

// Names and titles are shown on stream, so keep them to one tidy line.
// Control characters and bidi overrides could otherwise disguise the text.
export function cleanText(raw, max, fallback) {
  const text = String(raw ?? "")
    .replace(/[\p{Cc}‪-‮⁦-⁩]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...text].slice(0, max).join("").trim() || fallback;
}

export function newEvent(who, sound, now = Date.now()) {
  return {
    id: randomUUID(),
    who: cleanText(who, 30, "Someone"),
    sound: cleanText(sound, 60, "a sound"),
    at: now,
  };
}

function memoryStore() {
  let events = [];
  return {
    kind: "memory",
    async add(event) {
      events = [event, ...events].slice(0, MAX_EVENTS);
    },
    async recent() {
      return events;
    },
  };
}

// Upstash Redis over its REST API (no extra dependency).
function redisStore(url, token, key) {
  // One call, so the push, trim and expiry can't be separated by another writer.
  const ADD = `
    redis.call('LPUSH', KEYS[1], ARGV[1])
    redis.call('LTRIM', KEYS[1], 0, tonumber(ARGV[2]) - 1)
    redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
    return 1`;

  async function command(args) {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(6000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`Redis error: ${body.error || res.status}`);
    return body.result;
  }

  let cached = null; // { at, promise }
  return {
    kind: "redis",
    async add(event) {
      cached = null;
      await command(["EVAL", ADD, "1", key, JSON.stringify(event), String(MAX_EVENTS), String(EXPIRE_SECONDS)]);
    },
    recent() {
      if (!cached || Date.now() - cached.at > READ_CACHE_MS) {
        const promise = command(["LRANGE", key, "0", "-1"]).then((rows) =>
          (rows || []).flatMap((row) => {
            try {
              return [JSON.parse(row)];
            } catch {
              return []; // skip a damaged entry rather than fail the overlay
            }
          }),
        );
        cached = { at: Date.now(), promise };
        promise.catch(() => {
          if (cached?.promise === promise) cached = null; // don't cache failures
        });
      }
      return cached.promise;
    },
  };
}

export function createActivityStore(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return redisStore(url, token, env.ACTIVITY_KEY || "kenku:activity");
  return memoryStore();
}
