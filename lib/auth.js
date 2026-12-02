// Optional "Log in with Discord". Configuration, signed login cookies and the
// calls to Discord. No extra packages, and nothing is stored on the server:
// a login is a signed cookie, so changing SESSION_SECRET logs everyone out.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { cleanText } from "./activity.js";

export const SESSION_COOKIE = "kenku_session";
export const STATE_COOKIE = "kenku_oauth_state";

const REQUIRED = ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET", "PUBLIC_URL"];

function flag(raw, name) {
  const value = String(raw).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  throw new Error(`${name} must be true or false (got "${raw}").`);
}

// Reads the settings, and refuses to start on a combination that would lock
// everyone out or silently do nothing. Empty values count as unset.
export function loadAuthConfig(env = process.env) {
  const set = REQUIRED.filter((key) => env[key]);
  if (set.length === 0) {
    if (env.REQUIRE_LOGIN && flag(env.REQUIRE_LOGIN, "REQUIRE_LOGIN")) {
      throw new Error("REQUIRE_LOGIN is on, but Discord login isn't set up. Set " + REQUIRED.join(", ") + ".");
    }
    if (env.DISCORD_GUILD_ID) throw new Error("DISCORD_GUILD_ID needs Discord login to be set up too.");
    return { enabled: false, required: false };
  }
  const missing = REQUIRED.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Discord login is partly set up. Missing: ${missing.join(", ")}.`);

  if (env.SESSION_SECRET.length < 32) {
    throw new Error("SESSION_SECRET must be at least 32 characters. Try: openssl rand -hex 32");
  }
  let publicUrl;
  try {
    publicUrl = new URL(env.PUBLIC_URL);
    if (!["http:", "https:"].includes(publicUrl.protocol)) throw new Error();
  } catch {
    throw new Error('PUBLIC_URL must be a web address such as "https://kenku.example.com".');
  }
  if (env.DISCORD_GUILD_ID && !/^\d{15,25}$/.test(env.DISCORD_GUILD_ID)) {
    throw new Error("DISCORD_GUILD_ID must be the numeric server ID (Discord > right-click server > Copy Server ID).");
  }
  const days = Number(env.SESSION_DAYS || 7);
  if (!(days >= 1 && days <= 90)) throw new Error("SESSION_DAYS must be between 1 and 90.");

  return {
    enabled: true,
    required: env.REQUIRE_LOGIN ? flag(env.REQUIRE_LOGIN, "REQUIRE_LOGIN") : true,
    clientId: env.DISCORD_CLIENT_ID,
    clientSecret: env.DISCORD_CLIENT_SECRET,
    secret: env.SESSION_SECRET,
    guildId: env.DISCORD_GUILD_ID || null,
    redirectUri: `${publicUrl.origin}/auth/discord/callback`,
    sessionSeconds: Math.round(days * 86400),
    secureCookies: publicUrl.protocol === "https:",
    discordUrl: (env.DISCORD_URL || "https://discord.com").replace(/\/+$/, ""), // only changed by tests
  };
}

// ---- login cookie: base64url(JSON) + "." + HMAC ----

const mac = (secret, body) => createHmac("sha256", secret).update(body).digest("base64url");

export function signSession(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(secret, body)}`;
}

export function verifySession(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof token !== "string") return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(mac(secret, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString());
    return payload && payload.exp > nowSeconds && typeof payload.name === "string" ? payload : null;
  } catch {
    return null;
  }
}

export function readCookie(header, name) {
  for (const part of String(header || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

export function cookieHeader(name, value, { maxAge, secure }) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export const newState = () => randomBytes(16).toString("base64url");

// ---- Discord ----

export function authorizeUrl(config, state) {
  const url = new URL(`${config.discordUrl}/oauth2/authorize`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    // The member lookup is what checks server membership and gives the nickname.
    scope: config.guildId ? "identify guilds.members.read" : "identify",
    state,
  }).toString();
  return url.href;
}

async function discord(config, path, init = {}) {
  return fetch(`${config.discordUrl}/api/v10${path}`, { ...init, signal: AbortSignal.timeout(8000) });
}

// Returns { token, scopes }, or throws if Discord refuses the code.
export async function exchangeCode(config, code) {
  const res = await discord(config, "/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Discord refused the login code (${res.status}).`);
  return { token: body.access_token, scopes: String(body.scope || "").split(/[\s,]+/) };
}

async function getJson(config, path, token) {
  const res = await discord(config, path, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

// What the login cookie holds. Returns null for "not allowed": not in the
// required server, or didn't grant the permission to check. Throws if Discord
// itself is having trouble, which is different from being turned away.
export async function identify(config, { token, scopes }) {
  const user = await getJson(config, "/users/@me", token);
  if (user.status !== 200 || !user.body.id) throw new Error(`Discord user lookup failed (${user.status}).`);
  const account = user.body;

  let member = null;
  if (config.guildId) {
    if (!scopes.includes("guilds.members.read")) return null;
    const res = await getJson(config, `/users/@me/guilds/${config.guildId}/member`, token);
    if (res.status === 403 || res.status === 404) return null; // not in that server
    if (res.status !== 200) throw new Error(`Discord member lookup failed (${res.status}).`);
    member = res.body;
  }

  // Server nickname first, then Discord display name, then username.
  const name = cleanText(member?.nick || account.global_name || account.username, 30, "Someone");
  let avatar = null;
  if (member?.avatar && /^[\w]+$/.test(member.avatar)) {
    avatar = `https://cdn.discordapp.com/guilds/${config.guildId}/users/${account.id}/avatars/${member.avatar}.png?size=64`;
  } else if (account.avatar && /^[\w]+$/.test(account.avatar)) {
    avatar = `https://cdn.discordapp.com/avatars/${account.id}/${account.avatar}.png?size=64`;
  }
  return { id: String(account.id), name, avatar };
}
