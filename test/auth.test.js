import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { loadAuthConfig, signSession, verifySession, readCookie } from "../lib/auth.js";
import { newEvent } from "../lib/activity.js";

const GOOD = {
  DISCORD_CLIENT_ID: "cid",
  DISCORD_CLIENT_SECRET: "csecret",
  SESSION_SECRET: "x".repeat(32),
  PUBLIC_URL: "https://kenku.example.com/",
};

test("config: off, on, and refusing bad combinations", () => {
  assert.deepEqual(loadAuthConfig({}), { enabled: false, required: false });
  assert.deepEqual(loadAuthConfig({ DISCORD_CLIENT_ID: "", REQUIRE_LOGIN: "" }), { enabled: false, required: false }); // empty = unset
  const on = loadAuthConfig(GOOD);
  assert.equal(on.required, true, "login is required by default once set up");
  assert.equal(on.guildId, null);
  assert.equal(on.redirectUri, "https://kenku.example.com/auth/discord/callback");
  assert.equal(on.secureCookies, true);
  assert.equal(loadAuthConfig({ ...GOOD, REQUIRE_LOGIN: "false" }).required, false);
  assert.equal(loadAuthConfig({ ...GOOD, REQUIRE_LOGIN: "No" }).required, false);
  assert.equal(loadAuthConfig({ ...GOOD, PUBLIC_URL: "http://localhost:8787" }).secureCookies, false);
  assert.equal(loadAuthConfig({ ...GOOD, DISCORD_GUILD_ID: "123456789012345678" }).guildId, "123456789012345678");
  assert.equal(loadAuthConfig({ ...GOOD, SESSION_DAYS: "30" }).sessionSeconds, 30 * 86400);

  assert.throws(() => loadAuthConfig({ REQUIRE_LOGIN: "true" }), /isn't set up/);
  assert.throws(() => loadAuthConfig({ DISCORD_GUILD_ID: "123456789012345678" }), /needs Discord login/);
  assert.throws(() => loadAuthConfig({ DISCORD_CLIENT_ID: "cid" }), /Missing: DISCORD_CLIENT_SECRET, SESSION_SECRET, PUBLIC_URL/);
  assert.throws(() => loadAuthConfig({ ...GOOD, SESSION_SECRET: "short" }), /at least 32/);
  assert.throws(() => loadAuthConfig({ ...GOOD, PUBLIC_URL: "kenku.example.com" }), /PUBLIC_URL/);
  assert.throws(() => loadAuthConfig({ ...GOOD, DISCORD_GUILD_ID: "my-server" }), /numeric/);
  assert.throws(() => loadAuthConfig({ ...GOOD, REQUIRE_LOGIN: "maybe" }), /true or false/);
  assert.throws(() => loadAuthConfig({ ...GOOD, SESSION_DAYS: "0" }), /SESSION_DAYS/);
});

test("login cookies: signed, expiring, tamper-proof", () => {
  const secret = "s".repeat(32);
  const token = signSession({ id: "1", name: "Dan", exp: 1000 }, secret);
  assert.equal(verifySession(token, secret, 999).name, "Dan");
  assert.equal(verifySession(token, secret, 1000), null, "expired");
  assert.equal(verifySession(token, "t".repeat(32), 999), null, "wrong secret");
  const [body, sig] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ id: "1", name: "Admin", exp: 9e9 })).toString("base64url");
  for (const bad of [`${forged}.${sig}`, `${body}.`, `.${sig}`, `${token}.x`, "garbage", "", undefined, null]) {
    assert.equal(verifySession(bad, secret, 1), null, String(bad));
  }
  assert.equal(readCookie("a=1; kenku_session=abc=def; b=2", "kenku_session"), "abc=def");
  assert.equal(readCookie("a=1", "kenku_session"), null);
});

test("overlay events only keep Discord avatar addresses", () => {
  const ok = "https://cdn.discordapp.com/avatars/1/abc.png?size=64";
  assert.equal(newEvent("Dan", "s", 1, ok).avatar, ok);
  for (const bad of ["https://evil.example/a.png", "http://cdn.discordapp.com/a.png", "javascript:alert(1)", "https://cdn.discordapp.com/x\"onerror=1", null, 5]) {
    assert.equal("avatar" in newEvent("Dan", "s", 1, bad), false, String(bad));
  }
});

// ---- the real server, with stand-ins for Kenku FM and Discord ----

const listen = async (handler) => {
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
};
const json = (res, status, body) => { res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); };

async function startApp(t, extraEnv = {}, discordBehaviour = {}) {
  const kenku = await listen((req, res) => {
    if (req.url === "/v1/soundboard") return json(res, 200, { soundboards: [], sounds: [{ id: "s1", title: "Fireball", url: "file:///x" }] });
    json(res, 200, {});
  });
  const seen = { tokenForm: null };
  const discord = await listen(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    if (req.url === "/api/v10/oauth2/token") {
      seen.tokenForm = Object.fromEntries(new URLSearchParams(raw));
      if (seen.tokenForm.code !== "good-code") return json(res, 400, { error: "invalid_grant" });
      return json(res, 200, { access_token: "tok", scope: discordBehaviour.scope ?? "identify guilds.members.read" });
    }
    if (req.headers.authorization !== "Bearer tok") return json(res, 401, {});
    if (req.url === "/api/v10/users/@me") return json(res, 200, { id: "42", username: "dan", global_name: "Dan Display", avatar: "plain" });
    if (req.url.startsWith("/api/v10/users/@me/guilds/")) {
      if (discordBehaviour.memberStatus) return json(res, discordBehaviour.memberStatus, {});
      return json(res, 200, { nick: "Daniel the Bard", avatar: "guildpic", user: { id: "42" } });
    }
    json(res, 404, {});
  });
  const probe = await listen(() => {});
  const port = probe.address().port;
  probe.close(); await once(probe, "close");

  const env = {
    ...process.env, PORT: String(port), HOST: "127.0.0.1", KENKU_URL: `http://127.0.0.1:${kenku.address().port}`,
    DISCORD_URL: `http://127.0.0.1:${discord.address().port}`, DISCORD_CLIENT_ID: "cid", DISCORD_CLIENT_SECRET: "csecret",
    SESSION_SECRET: "x".repeat(40), PUBLIC_URL: `http://127.0.0.1:${port}`, DISCORD_GUILD_ID: "", REQUIRE_LOGIN: "", ...extraEnv,
  };
  const child = spawn(process.execPath, ["server.js"], { env, stdio: "ignore" });
  t.after(() => { child.kill(); kenku.close(); discord.close(); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(`${base}/api/me`); break; } catch { if (i > 50) throw new Error("server did not start"); await new Promise((r) => setTimeout(r, 100)); }
  }
  const call = (path, { cookie, ...init } = {}) => fetch(base + path, { redirect: "manual", ...init, headers: { ...(cookie && { cookie }), ...init.headers } });
  const setCookies = (res) => res.headers.getSetCookie();
  const cookieValue = (res, name) => setCookies(res).map((c) => c.split(";")[0]).find((c) => c.startsWith(`${name}=`));
  // The whole login, as a browser would do it. Returns the callback response.
  async function login({ code = "good-code" } = {}) {
    const start = await call("/auth/discord");
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const stateCookie = cookieValue(start, "kenku_oauth_state");
    return { start, state, callback: await call(`/auth/discord/callback?code=${code}&state=${state}`, { cookie: stateCookie }) };
  }
  const play = (cookie, who = "Typed Name") => call("/api/soundboard/play", { method: "PUT", cookie, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "s1", who }) });
  const activity = async () => (await (await call("/api/activity")).json()).events;
  const waitForEvents = async (n) => { for (let i = 0; i < 50; i++) { const e = await activity(); if (e.length >= n) return e; await new Promise((r) => setTimeout(r, 50)); } return activity(); };
  return { base, call, login, play, setCookies, cookieValue, seen, activity, waitForEvents };
}

test("login required, members only: the whole flow", async (t) => {
  const app = await startApp(t, { DISCORD_GUILD_ID: "123456789012345678" });

  // Not logged in: the sounds are closed, the page and overlay data are open.
  assert.equal((await app.call("/api/soundboard")).status, 401);
  assert.equal((await app.call("/api/soundboard/playback")).status, 401);
  assert.equal((await app.play()).status, 401);
  assert.equal((await app.call("/api/audio/s1")).status, 401);
  assert.equal((await app.call("/")).status, 200);
  assert.equal((await app.call("/api/activity")).status, 200);
  assert.equal((await app.call("/embed")).status, 200);
  const me = await (await app.call("/api/me")).json();
  assert.deepEqual(me, { login: { enabled: true, required: true, members: true }, user: null });
  assert.equal(("kenkuUrl" in (await (await app.call("/api/config")).json())), false, "the internal Kenku address isn't published");

  // Sent to Discord with the right request, and a state cookie.
  const start = await app.call("/auth/discord");
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get("location"));
  assert.equal(to.pathname, "/oauth2/authorize");
  assert.equal(to.searchParams.get("client_id"), "cid");
  assert.equal(to.searchParams.get("scope"), "identify guilds.members.read");
  assert.equal(to.searchParams.get("redirect_uri"), `${app.base}/auth/discord/callback`);
  assert.match(app.setCookies(start)[0], /HttpOnly; SameSite=Lax/);

  // A callback we didn't start, or with no state cookie, is refused.
  let res = await app.call("/auth/discord/callback?code=good-code&state=made-up", { cookie: app.cookieValue(start, "kenku_oauth_state") });
  assert.equal(res.headers.get("location"), "/?login=state");
  assert.equal(app.cookieValue(res, "kenku_session"), undefined);
  res = await app.call("/auth/discord/callback?code=good-code&state=" + to.searchParams.get("state"));
  assert.equal(res.headers.get("location"), "/?login=state");
  // Declined on Discord's screen, or a bad code.
  res = await app.call(`/auth/discord/callback?error=access_denied&state=${to.searchParams.get("state")}`, { cookie: app.cookieValue(start, "kenku_oauth_state") });
  assert.equal(res.headers.get("location"), "/?login=denied");
  assert.equal((await app.login({ code: "bad" })).callback.headers.get("location"), "/?login=error");

  // A real login.
  const { callback } = await app.login();
  assert.equal(callback.headers.get("location"), "/");
  assert.equal(app.seen.tokenForm.client_secret, "csecret");
  assert.equal(app.seen.tokenForm.redirect_uri, `${app.base}/auth/discord/callback`);
  const session = app.cookieValue(callback, "kenku_session");
  assert.ok(session);
  assert.doesNotMatch(session, /tok\b/, "Discord's token isn't kept");

  const mine = await (await app.call("/api/me", { cookie: session })).json();
  assert.equal(mine.user.name, "Daniel the Bard"); // the server nickname, not the display name
  assert.equal((await app.call("/api/soundboard", { cookie: session })).status, 200);

  // The name comes from the login, whatever the browser sends.
  assert.equal((await app.play(session, "Hacker")).status, 200);
  const [event] = await app.waitForEvents(1);
  assert.equal(event.who, "Daniel the Bard");
  assert.equal(event.avatar, "https://cdn.discordapp.com/guilds/123456789012345678/users/42/avatars/guildpic.png?size=64");

  // A tampered cookie is no login.
  const forged = session.replace(/^kenku_session=[^.]+/, `kenku_session=${Buffer.from(JSON.stringify({ name: "Admin", exp: 9e9 })).toString("base64url")}`);
  assert.equal((await app.play(forged)).status, 401);

  // Logging out clears it.
  const out = await app.call("/auth/logout", { method: "POST", cookie: session });
  assert.match(app.setCookies(out)[0], /kenku_session=; .*Max-Age=0/);
  assert.equal((await app.call("/auth/logout")).status, 404, "logout is POST only");
});

test("members only: someone outside the server, or who withheld permission, is turned away", async (t) => {
  for (const behaviour of [{ memberStatus: 404 }, { memberStatus: 403 }, { scope: "identify" }]) {
    const app = await startApp(t, { DISCORD_GUILD_ID: "123456789012345678" }, behaviour);
    const { callback } = await app.login();
    assert.equal(callback.headers.get("location"), "/?login=notmember", JSON.stringify(behaviour));
    assert.equal(app.cookieValue(callback, "kenku_session"), undefined);
  }
  // Discord itself failing is "try again", not "you're not allowed".
  const app = await startApp(t, { DISCORD_GUILD_ID: "123456789012345678" }, { memberStatus: 500 });
  assert.equal((await app.login()).callback.headers.get("location"), "/?login=error");
});

test("no server restriction: any Discord account, display name", async (t) => {
  const app = await startApp(t);
  const { start, callback } = await app.login();
  assert.equal(new URL(start.headers.get("location")).searchParams.get("scope"), "identify");
  const session = app.cookieValue(callback, "kenku_session");
  assert.equal((await (await app.call("/api/me", { cookie: session })).json()).user.name, "Dan Display");
  await app.play(session);
  assert.equal((await app.waitForEvents(1))[0].avatar, "https://cdn.discordapp.com/avatars/42/plain.png?size=64");
});

test("REQUIRE_LOGIN=false: logging in is optional", async (t) => {
  const app = await startApp(t, { REQUIRE_LOGIN: "false" });
  assert.equal((await (await app.call("/api/me")).json()).login.required, false);
  assert.equal((await app.play(undefined, "Typed Name")).status, 200); // no login, typed name
  assert.equal((await app.waitForEvents(1))[0].who, "Typed Name");
  const session = app.cookieValue((await app.login()).callback, "kenku_session");
  await app.play(session, "Typed Name");
  assert.equal((await app.waitForEvents(2))[0].who, "Dan Display"); // a login still wins
});

test("login not set up: works as before, and a contradictory setup refuses to start", async (t) => {
  const app = await startApp(t, { DISCORD_CLIENT_ID: "", DISCORD_CLIENT_SECRET: "", SESSION_SECRET: "", PUBLIC_URL: "" });
  assert.equal((await app.play(undefined, "Typed Name")).status, 200);
  assert.equal((await app.call("/auth/discord")).status, 404);
  assert.deepEqual((await (await app.call("/api/me")).json()).login, { enabled: false, required: false, members: false });

  const child = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: "0", REQUIRE_LOGIN: "true", DISCORD_CLIENT_ID: "", SESSION_SECRET: "", PUBLIC_URL: "", DISCORD_CLIENT_SECRET: "" }, stdio: ["ignore", "ignore", "pipe"] });
  let err = ""; child.stderr.on("data", (d) => (err += d));
  const [code] = await once(child, "exit");
  assert.equal(code, 1);
  assert.match(err, /REQUIRE_LOGIN is on/);
});
