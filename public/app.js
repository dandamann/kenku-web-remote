const boardsEl = document.getElementById("boards");
const statusEl = document.getElementById("status");
const stopAllBtn = document.getElementById("stopAll");
const toastEl = document.getElementById("toast");

const whoEl = document.getElementById("who");

// The name shown on the stream overlay. Kept in this browser only.
const NAME_KEY = "kenku-remote-name";
try {
  whoEl.value = localStorage.getItem(NAME_KEY) || "";
} catch {
  // Private mode: the name works for this visit but isn't remembered.
}
whoEl.addEventListener("input", () => {
  try {
    localStorage.setItem(NAME_KEY, whoEl.value.trim());
  } catch {
    // ignore
  }
});

let soundsById = new Map(); // id -> full sound object
let playing = new Set(); // ids currently playing (from Kenku)
let pending = new Set(); // ids we just tapped, awaiting confirmation
let toastTimer;
let previewsEnabled = false; // set from /api/config
let previewAudio = null; // the one sound currently previewing in this browser
let previewId = null;
let previewSound = null;

function toast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.classList.toggle("error", isError);
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 3200);
}

// Copies the OBS overlay address. Browsers only allow clipboard access on HTTPS or
// localhost, so elsewhere (e.g. http://192.168.x.x) the link is shown to copy by hand.
const copyOverlayBtn = document.getElementById("copyOverlay");
let copiedTimer;
copyOverlayBtn.addEventListener("click", async () => {
  const link = new URL("/embed", location.origin).href;
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    prompt("Copy this overlay link:", link);
    return;
  }
  copyOverlayBtn.textContent = "✓";
  toast("Overlay link copied");
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copyOverlayBtn.textContent = "🔗"), 1500);
});

function setOnline(ok) {
  statusEl.classList.toggle("ok", ok);
  statusEl.classList.toggle("bad", !ok);
}

async function api(pathname, init) {
  const res = await fetch(pathname, init);
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(body.message || res.statusText);
    err.body = body;
    err.status = res.status;
    throw err;
  }
  return body;
}

function isHttp(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

// A sound titled "Airhorn 📯" shows the emoji large and "Airhorn" as the label.
const TRAILING_EMOJI =
  /\s*((?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\uFE0F|\u200D|\p{Emoji_Modifier}|\p{Extended_Pictographic}|\p{Regional_Indicator})*)\s*$/u;

function splitEmoji(title) {
  const m = TRAILING_EMOJI.exec(title);
  const name = m ? title.slice(0, m.index).trim() : title;
  // A title that is only an emoji stays as plain text.
  return m && name ? { name, emoji: m[1] } : { name: title, emoji: "" };
}

// Favourites live only in this browser (localStorage), as an ordered list of
// sound ids. The star on each button adds or removes one.
const FAV_KEY = "kenku-remote-favourites";
let favourites = loadFavourites();
let lastData = null; // last /api/soundboard response, so toggling a favourite can re-render

function loadFavourites() {
  try {
    const ids = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

function toggleFavourite(id) {
  favourites = favourites.includes(id) ? favourites.filter((f) => f !== id) : [...favourites, id];
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(favourites));
  } catch {
    // Storage blocked (private mode): favourites still work until reload.
  }
  navigator.vibrate?.(30);
  renderBoards();
}

// A tile is the sound button plus a sibling star button (buttons can't nest).
function makeSoundButton(sound, board) {
  const tile = document.createElement("div");
  tile.className = "tile";

  const btn = document.createElement("button");
  btn.className = "sound";
  btn.type = "button";
  btn.dataset.id = sound.id;
  if (isHttp(board.background)) {
    btn.style.backgroundImage = `url("${board.background}")`;
  }
  const { name, emoji } = splitEmoji(sound.title || "Untitled");
  if (emoji) {
    const icon = document.createElement("span");
    icon.className = "emoji";
    icon.textContent = emoji;
    btn.appendChild(icon);
  }
  const label = document.createElement("span");
  label.textContent = name;
  btn.appendChild(label);
  btn.addEventListener("click", () => toggle(sound.id));
  tile.appendChild(btn);

  const isFav = favourites.includes(sound.id);
  const star = document.createElement("button");
  star.className = "star";
  star.type = "button";
  star.classList.toggle("on", isFav);
  star.textContent = isFav ? "\u2605" : "\u2606";
  star.setAttribute("aria-label", `${isFav ? "Remove" : "Add"} ${name} ${isFav ? "from" : "to"} favourites`);
  star.setAttribute("aria-pressed", String(isFav));
  star.addEventListener("click", () => toggleFavourite(sound.id));
  tile.appendChild(star);

  if (previewsEnabled) {
    tile.classList.add("has-preview");
    const prev = document.createElement("button");
    prev.className = "preview";
    prev.type = "button";
    prev.dataset.id = sound.id;
    prev.addEventListener("click", () => togglePreview(sound));
    tile.appendChild(prev);
  }

  return tile;
}

function makeSection(title, buttons) {
  const section = document.createElement("section");
  const h = document.createElement("h2");
  h.className = "board-title";
  h.textContent = title;
  section.appendChild(h);
  const grid = document.createElement("div");
  grid.className = "grid";
  for (const btn of buttons) grid.appendChild(btn);
  section.appendChild(grid);
  return section;
}

function renderBoards() {
  const boards = lastData.soundboards || [];

  if (boards.length === 0) {
    boardsEl.innerHTML =
      '<p class="empty">No soundboards found in Kenku FM.<br>Create a soundboard in the Kenku app, then pull to refresh.</p>';
    return;
  }

  boardsEl.innerHTML = "";

  // Favourites keep the order they were added in, and use their own board's
  // background.
  const boardOf = new Map();
  for (const board of boards) {
    for (const id of board.sounds || []) if (!boardOf.has(id)) boardOf.set(id, board);
  }
  const favButtons = favourites
    .filter((id) => soundsById.has(id) && boardOf.has(id))
    .map((id) => makeSoundButton(soundsById.get(id), boardOf.get(id)));
  if (favButtons.length) boardsEl.appendChild(makeSection("Favourites", favButtons));

  for (const board of boards) {
    const buttons = (board.sounds || [])
      .filter((id) => soundsById.has(id))
      .map((id) => makeSoundButton(soundsById.get(id), board));
    boardsEl.appendChild(makeSection(board.title || "Soundboard", buttons));
  }
  applyPlayingClasses();
  applyPreviewClasses();
}

// Shown instead of the sounds when the server needs a login the browser doesn't have.
let allowed = true;
function showLogin(message) {
  allowed = false;
  stopPolling();
  setOnline(false);
  const text = document.createElement("p");
  text.className = "empty";
  text.textContent = message || "Log in with Discord to use the soundboard.";
  const button = document.createElement("a");
  button.className = "login-btn";
  button.href = "/auth/discord";
  button.textContent = "Log in with Discord";
  boardsEl.replaceChildren(text, button);
}

async function loadBoards() {
  try {
    const data = await api("/api/soundboard");
    setOnline(true);

    soundsById = new Map((data.sounds || []).map((s) => [s.id, s]));
    lastData = data;
    renderBoards();
  } catch (err) {
    if (err.status === 401) return showLogin("Your login has expired. Please log in again.");
    setOnline(false);
    boardsEl.innerHTML = `<p class="empty">${escapeHtml(
      err.body?.message || err.message
    )}<br><br>Check that Kenku FM is running and the remote is enabled.</p>`;
  }
}

// Preview loudness is this browser's own slider, scaled by each sound's Kenku
// volume. The slider is squared because hearing is roughly logarithmic: a linear
// one does almost nothing until the very bottom of its travel.
const VOLUME_KEY = "kenku-remote-preview-volume";
const volumeEl = document.getElementById("previewVolume");
volumeEl.value = loadPreviewVolume();
volumeEl.addEventListener("input", () => {
  if (previewAudio) previewAudio.volume = previewVolume(previewSound);
  try {
    localStorage.setItem(VOLUME_KEY, volumeEl.value);
  } catch {
    // Storage blocked: the setting lasts until reload.
  }
});

function loadPreviewVolume() {
  try {
    return localStorage.getItem(VOLUME_KEY) ?? "50";
  } catch {
    return "50";
  }
}

function previewVolume(sound) {
  const level = (volumeEl.value / 100) ** 2;
  return Math.min(1, Math.max(0, (sound.volume ?? 1) * level));
}

// Preview plays the file in this browser only (not through Kenku), one at a time.
function applyPreviewClasses() {
  for (const btn of boardsEl.querySelectorAll(".preview")) {
    const on = btn.dataset.id === previewId;
    btn.classList.toggle("on", on);
    btn.textContent = on ? "\u25A0" : "\u{1F3A7}"; // stop square, or headphones
    const hint = on ? "Stop preview" : "Preview on this device only";
    btn.setAttribute("aria-label", hint);
    btn.title = hint;
  }
}

function stopPreview() {
  previewAudio?.pause();
  previewAudio = null;
  previewId = null;
  applyPreviewClasses();
}

function togglePreview(sound) {
  const wasPlaying = previewId === sound.id;
  stopPreview();
  if (wasPlaying) return;

  const audio = new Audio(`/api/audio/${encodeURIComponent(sound.id)}`);
  audio.loop = Boolean(sound.loop);
  audio.volume = previewVolume(sound);
  previewSound = sound;
  audio.addEventListener("ended", () => {
    if (previewAudio === audio) stopPreview();
  });
  audio.addEventListener("error", () => {
    if (previewAudio === audio) stopPreview();
    toast("Couldn't play that preview. Check the sounds mount.", true);
  });
  previewAudio = audio;
  previewId = sound.id;
  applyPreviewClasses();
  audio.play().catch(() => {});
}

function applyPlayingClasses() {
  for (const btn of boardsEl.querySelectorAll(".sound")) {
    const id = btn.dataset.id;
    btn.classList.toggle("playing", playing.has(id));
    btn.classList.toggle("pending", pending.has(id) && !playing.has(id));
  }
}

async function toggle(id) {
  const isPlaying = playing.has(id);
  pending.add(id);
  applyPlayingClasses();
  try {
    await api(`/api/soundboard/${isPlaying ? "stop" : "play"}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, who: whoEl.value }),
    });
    // Optimistically reflect the new state until the next poll confirms it.
    if (isPlaying) playing.delete(id);
    else playing.add(id);
    applyPlayingClasses();
    refreshPlayback();
  } catch (err) {
    if (err.status === 401) return showLogin("Your login has expired. Please log in again.");
    setOnline(false);
    toast(err.body?.message || err.message, true);
  } finally {
    pending.delete(id);
    applyPlayingClasses();
  }
}

async function refreshPlayback() {
  try {
    const data = await api("/api/soundboard/playback");
    setOnline(true);
    playing = new Set((data.sounds || []).map((s) => s.id));
    applyPlayingClasses();
  } catch (err) {
    if (err.status === 401) return showLogin("Your login has expired. Please log in again.");
    setOnline(false);
  }
}

async function stopAll() {
  const ids = [...playing];
  if (ids.length === 0) return;
  stopAllBtn.disabled = true;
  try {
    await Promise.all(
      ids.map((id) =>
        api("/api/soundboard/stop", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        })
      )
    );
    playing.clear();
    applyPlayingClasses();
    refreshPlayback();
  } catch (err) {
    if (err.status === 401) return showLogin("Your login has expired. Please log in again.");
    toast(err.body?.message || err.message, true);
  } finally {
    stopAllBtn.disabled = false;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

stopAllBtn.addEventListener("click", stopAll);

// Poll playback for the now-playing highlight, but only while the page is
// actually on screen — no point hammering Kenku when the phone is locked.
const POLL_MS = 5000;
let pollTimer;
function startPolling() {
  if (pollTimer) return;
  refreshPlayback();
  pollTimer = setInterval(refreshPlayback, POLL_MS);
}
function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}

// When the phone wakes / tab refocuses, refetch boards (a soundboard added in
// Kenku mid-session shows up without a manual reload) and resume polling.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopPolling();
  } else if (allowed) {
    loadBoards();
    startPolling();
  }
});

const LOGIN_MESSAGES = {
  denied: "Discord login was cancelled.",
  notmember: "That Discord account isn't in the server this soundboard is for.",
  state: "That login link was out of date. Please try again.",
  error: "Discord couldn't be reached. Please try again.",
};

// Shows who is playing, or how to log in. Returns false if the soundboard
// can't be used until the person logs in.
function showAccount({ login, user }) {
  document.getElementById("account").hidden = !user;
  document.getElementById("loginBtn").hidden = Boolean(user) || !login.enabled || login.required;
  // The typed name is only for when nobody is logged in and playing without a login is allowed.
  document.getElementById("whoRow").hidden = Boolean(user) || login.required;
  if (user) {
    document.getElementById("accountName").textContent = user.name;
    const avatar = document.getElementById("accountAvatar");
    avatar.hidden = !user.avatar;
    if (user.avatar) avatar.src = user.avatar;
  }
  return !(login.required && !user);
}

document.getElementById("logout").addEventListener("click", async () => {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {
    // Reloading shows the real state either way.
  }
  location.reload();
});

async function init() {
  const reason = new URLSearchParams(location.search).get("login");
  if (reason) history.replaceState(null, "", location.pathname); // so a reload doesn't repeat it

  try {
    const config = await api("/api/config");
    previewsEnabled = Boolean(config.previews);
    // The switcher bar only appears when the server has the other app's address.
    if (config.bardicUrl) {
      document.getElementById("bardicLink").href = config.bardicUrl;
      document.querySelector(".app-switcher").hidden = false;
    }
    document.getElementById("previewVolumeRow").hidden = !previewsEnabled;
  } catch {
    // Previews stay off; loadBoards reports the connection problem itself.
  }

  try {
    if (!showAccount(await api("/api/me"))) {
      showLogin(LOGIN_MESSAGES[reason]);
      return;
    }
  } catch {
    // Without login information, carry on: the server answers 401 if one is needed.
  }
  if (reason) toast(LOGIN_MESSAGES[reason] || "Login failed.", true);
  loadBoards();
  startPolling();
}
init();
