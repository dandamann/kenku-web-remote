import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { cleanText, createActivityStore, newEvent, MAX_EVENTS } from "../lib/activity.js";

test("cleanText keeps one tidy line and a fallback", () => {
  assert.equal(cleanText("  Dan \n\t mann  ", 30, "x"), "Dan mann");
  assert.equal(cleanText("a‮b", 30, "x"), "a b"); // bidi override removed
  assert.equal(cleanText("", 30, "Someone"), "Someone");
  assert.equal(cleanText(undefined, 30, "Someone"), "Someone");
  assert.equal(cleanText("😀".repeat(40), 30, "x"), "😀".repeat(30)); // never splits an emoji
  assert.equal(cleanText("Airhorn 📯", 60, "x"), "Airhorn 📯");
});

test("memory store keeps the newest events first, capped", async () => {
  const store = createActivityStore({});
  assert.equal(store.kind, "memory");
  for (let i = 0; i < MAX_EVENTS + 5; i++) await store.add(newEvent(`p${i}`, "s", i));
  const events = await store.recent();
  assert.equal(events.length, MAX_EVENTS);
  assert.equal(events[0].who, `p${MAX_EVENTS + 4}`);
});

test("redis store sends the right commands and shares reads", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let list = [];
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const [cmd, ...args] = JSON.parse(init.body);
    calls.push([url, init.headers.Authorization, cmd, args]);
    if (cmd === "EVAL") list = [args[3], ...list].slice(0, Number(args[4]));
    return { ok: true, json: async () => ({ result: cmd === "LRANGE" ? list : 1 }) };
  };
  const store = createActivityStore({ KV_REST_API_URL: "https://r.example", KV_REST_API_TOKEN: "tok", ACTIVITY_KEY: "k" });
  assert.equal(store.kind, "redis");
  await store.add(newEvent("Dan", "Fireball", 1));
  assert.equal(calls[0][0], "https://r.example");
  assert.equal(calls[0][1], "Bearer tok");
  assert.equal(calls[0][3][2], "k");
  const [first, second] = await Promise.all([store.recent(), store.recent()]);
  assert.equal(first[0].who, "Dan");
  assert.equal(calls.filter((c) => c[2] === "LRANGE").length, 1, "two overlays, one Redis read");
  await store.add(newEvent("Sam", "Airhorn", 2));
  assert.equal((await store.recent())[0].who, "Sam", "a new play is visible straight away");
  assert.equal(createActivityStore({ UPSTASH_REDIS_REST_URL: "u", UPSTASH_REDIS_REST_TOKEN: "t" }).kind, "redis");
});

test("redis store skips damaged entries and does not cache failures", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let fail = true;
  globalThis.fetch = async () => (fail
    ? { ok: false, status: 500, json: async () => ({ error: "boom" }) }
    : { ok: true, json: async () => ({ result: ["not json", JSON.stringify({ id: "a", who: "Dan", sound: "s", at: 1 })] }) });
  const store = createActivityStore({ KV_REST_API_URL: "u", KV_REST_API_TOKEN: "t" });
  await assert.rejects(store.recent(), /Redis error/);
  fail = false;
  assert.deepEqual((await store.recent()).map((e) => e.who), ["Dan"]);
});

// The real server, with a stand-in for Kenku FM.
test("plays are recorded by the server", async (t) => {
  let playStatus = 200;
  const kenku = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/soundboard") return res.end(JSON.stringify({ soundboards: [], sounds: [{ id: "s1", title: "Fireball 🔥", url: "file:///x" }] }));
    res.statusCode = playStatus;
    res.end("{}");
  }).listen(0, "127.0.0.1");
  await once(kenku, "listening");
  const probe = http.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");

  const child = spawn(process.execPath, ["server.js"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", KENKU_URL: `http://127.0.0.1:${kenku.address().port}`, KV_REST_API_URL: "", KV_REST_API_TOKEN: "" },
    stdio: "ignore",
  });
  t.after(() => { child.kill(); kenku.close(); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(`${base}/api/config`); break; } catch { if (i > 50) throw new Error("server did not start"); await new Promise((r) => setTimeout(r, 100)); }
  }
  const put = (path, body) => fetch(base + path, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const activity = async () => (await (await fetch(`${base}/api/activity`)).json());
  const waitFor = async (count) => {
    for (let i = 0; i < 50; i++) { const a = await activity(); if (a.events.length >= count) return a; await new Promise((r) => setTimeout(r, 50)); }
    return activity();
  };

  assert.deepEqual((await activity()).events, []);
  assert.equal((await put("/api/soundboard/play", { id: "s1", who: "  Dan\nmann " })).status, 200);
  let a = await waitFor(1);
  assert.equal(a.events[0].who, "Dan mann");
  assert.equal(a.events[0].sound, "Fireball 🔥"); // the title comes from Kenku, not the browser
  assert.ok(Math.abs(a.now - Date.now()) < 5000);

  await put("/api/soundboard/play", { id: "nope" }); // unknown sound, no name
  a = await waitFor(2);
  assert.deepEqual([a.events[0].who, a.events[0].sound], ["Someone", "a sound"]);
  assert.equal(a.events[1].who, "Dan mann"); // newest first

  await put("/api/soundboard/stop", { id: "s1", who: "Dan" }); // stopping isn't a play
  playStatus = 500;
  await put("/api/soundboard/play", { id: "s1", who: "Failed" }); // Kenku refused
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await activity()).events.length, 2);

  const page = await fetch(`${base}/embed`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /embed\.js/);
  for (const file of ["/embed.js", "/embed.css"]) assert.equal((await fetch(base + file)).status, 200);
});
