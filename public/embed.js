// View-only overlay for OBS: who played which sound, shown briefly.
const params = new URLSearchParams(location.search);
const number = (name, fallback, min, max) => {
  const n = Number(params.get(name) ?? fallback);
  return n >= min && n <= max ? n : fallback;
};
const SHOW_MS = number('seconds', 10, 1, 300) * 1000; // how long each play stays up
const COUNT = Math.floor(number('count', 3, 1, 10)); // how many at once
const POLL_MS = number('refresh', 2, 1, 60) * 1000;
const FADE_MS = 700;
const SHOW_AVATARS = params.get('avatars') !== 'off'; // Discord pictures, when people logged in

// ?background= colours the page and ?card= the box behind each play.
// Hex works without "#", which would otherwise cut the address short.
function colour(name) {
  let value = (params.get(name) || '').trim();
  if (/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) value = `#${value}`;
  return CSS.supports('color', value) ? value : null;
}
for (const name of ['background', 'card']) {
  const value = colour(name);
  if (value) document.documentElement.style.setProperty(`--${name}`, value);
}

const list = document.getElementById('plays');
const message = document.getElementById('message');
const rows = new Map(); // event id -> <li>
let events = [];
let clockOffset = 0; // server time minus this computer's time, so a wrong clock doesn't matter

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function render() {
  const now = Date.now() + clockOffset;
  const live = events.filter((e) => now - e.at < SHOW_MS).slice(0, COUNT);
  const ids = new Set(live.map((e) => e.id));
  for (const [id, li] of rows) {
    if (!ids.has(id)) {
      li.remove();
      rows.delete(id);
    }
  }
  live.forEach((e, i) => {
    let li = rows.get(e.id);
    if (!li) {
      li = document.createElement('li');
      if (SHOW_AVATARS && e.avatar) {
        const img = document.createElement('img');
        img.className = 'avatar';
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.onerror = () => img.remove();
        img.src = e.avatar;
        li.append(img);
      }
      li.append(el('span', 'who', e.who), el('span', 'verb', 'played'), el('span', 'sound', e.sound));
      rows.set(e.id, li);
    }
    li.classList.toggle('ending', now - e.at > SHOW_MS - FADE_MS);
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
  });
}

let loaded = false;
async function refresh() {
  try {
    const res = await fetch('/api/activity', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Error ${res.status}`);
    const data = await res.json();
    clockOffset = data.now - Date.now();
    events = data.events;
    loaded = true;
    message.hidden = true;
    render();
  } catch {
    // Keep what's on screen. Only say something if nothing has ever loaded.
    if (!loaded) {
      message.textContent = 'Connecting to the soundboard…';
      message.hidden = false;
    }
  } finally {
    setTimeout(refresh, POLL_MS);
  }
}

// After an update is deployed, an overlay left open in OBS would keep running its old
// code. So once a minute, compare its files with what they were at load and reload
// if they differ. A failed check changes nothing.
const UPDATE_CHECK_MS = 60000;
const OVERLAY_FILES = ['/embed', '/embed.js', '/embed.css'];
let loadedFiles = null;

async function overlayFiles() {
  const parts = await Promise.all(OVERLAY_FILES.map(async (file) => {
    const res = await fetch(file, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Error ${res.status}`);
    return res.text();
  }));
  return parts.join('\0');
}

async function checkForUpdate() {
  try {
    const current = await overlayFiles();
    if (loadedFiles === null) loadedFiles = current;
    else if (current !== loadedFiles) location.reload();
  } catch {}
}

setInterval(render, 500); // expire plays between polls
checkForUpdate();
setInterval(checkForUpdate, UPDATE_CHECK_MS);
refresh();
