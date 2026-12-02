# kenku-web-remote

A mobile web remote for the [Kenku FM](https://www.kenku.fm/) soundboard. Host it
on your LAN (e.g. in Portainer), open it on your phone, and tap your soundboard
buttons during a session. Shows what's currently playing, tap again to stop a
sound, and a **Stop all** button to kill everything at once.

The app is a tiny Node/Fastify server that serves a mobile-first web UI **and
proxies** to Kenku FM's remote API. The proxy matters: Kenku's remote server
sends no CORS headers, so a phone browser can't call it directly — the container
talks to Kenku, the phone only talks to the container.

## Prerequisites: enable the Kenku remote

1. In Kenku FM open **Settings → Remote**.
2. Enable the remote control server.
3. Set the **host to `0.0.0.0`** (not the default `127.0.0.1`) so other devices —
   including the Docker container — can reach it over your LAN. Leave the port at
   `3333` unless you have a reason to change it.
4. Note your computer's LAN IP (e.g. `192.168.1.20`). You'll point the app at
   `http://<that-ip>:3333`.

## Run in Portainer

1. In Portainer create a **Stack** and paste the contents of
   [`docker-compose.yml`](./docker-compose.yml) (or point it at this Git repo).
2. Set the `KENKU_URL` environment variable to your computer's Kenku address,
   e.g. `http://192.168.1.20:3333`.
   - If Kenku runs on the **same host** as Docker, the default
     `http://host.docker.internal:3333` works because the stack maps
     `host.docker.internal` to the host gateway.
3. Deploy, then open `http://<portainer-host>:8787` on your phone.

> Tip: "Add to Home Screen" in your phone browser gives you a full-screen,
> app-like launcher.

## Run locally (dev)

```bash
npm install
KENKU_URL=http://127.0.0.1:3333 npm start
# open http://localhost:8787
```

## Configuration

| Variable    | Default                            | Description                             |
| ----------- | ---------------------------------- | --------------------------------------- |
| `KENKU_URL` | `http://host.docker.internal:3333` | Base URL of the Kenku FM remote server. |
| `SOUNDBOARDS` | _(all)_                          | Comma-separated soundboard titles to show, e.g. `Combat,Ambience`. Case-insensitive; unset shows everything. |
| `SOUNDS_PREFIX` | _(off)_                         | The sounds folder as Kenku reports it, e.g. `/home/me/Music/Sounds`. Comma-separate several names for the same folder. Enables in-browser previews. |
| `SOUNDS_HOST_PATH` | `./sounds`                    | Where that folder is mounted on the Docker host. Mounted read-only at `/sounds`. |
| `BARDIC_URL` | _(off)_                          | Full `http(s)://` address of a Bardic Inspiration app. Shows a bottom bar linking to it. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | _(off)_ | Upstash Redis for the overlay's recent plays. Without them they're kept in memory. |
| `PORT`      | `8787`                             | Port the web app listens on.            |
| `HOST`      | `0.0.0.0`                          | Interface the web app binds to.         |

## Stream overlay (OBS)

`/embed` is a view-only page with a transparent background that shows who played which sound:
"Dan played Fireball 🔥". In OBS, add a **Browser** source with the URL `https://<your-app>/embed`
and a size of about 500 × 250.

The name comes from the **Your name** box at the top of the main page. It's saved in that
browser, so each person enters it once per device. Without a name, plays show as "Someone".
Names aren't verified, so anyone can type any name. Only plays that Kenku accepted are shown,
not stops, previews or failures.

| URL | Result |
| --- | --- |
| `/embed` | The last 3 plays, each shown for 10 seconds |
| `/embed?count=5` | Up to 5 at once (1 to 10) |
| `/embed?seconds=20` | Keep each play up for 20 seconds (1 to 300) |
| `/embed?refresh=1` | Check for new plays every second (default 2, up to 60) |
| `/embed?background=00ff00` | Page colour (transparent by default) |
| `/embed?card=000000cc` | Colour of the box behind each play |

Colours are hex **without** `#` (3, 4, 6 or 8 digits), or a name such as `green`. Combine options with
`&`, e.g. `/embed?count=5&seconds=20`. The overlay reloads itself when a new version is deployed.

Recent plays are kept in memory by default, which is enough for one container. They're cleared when
it restarts, which doesn't matter for an overlay. To keep them across restarts, set
`KV_REST_API_URL` and `KV_REST_API_TOKEN` (or the `UPSTASH_REDIS_REST_*` names) for an Upstash Redis
database. The newest 20 plays are kept for up to an hour, under the key `kenku:activity` (change it with `ACTIVITY_KEY`).
Each open overlay reads Redis at most once a second, shared between overlays.

## Favourites

Tap the star on a sound to add or remove it from a **Favourites** row at the
top. Favourites are saved in that browser only, so
each phone keeps its own list.

## Previewing sounds in the browser

Each sound gets a 🎧 button that plays the file in your browser (not through
Kenku), so you can audition sounds from the sofa. It's off until you set it up,
because Kenku reports `file://` paths on its own machine and this app needs to
read the same files:

1. Share your Kenku sounds folder from the Kenku machine (NFS or SMB) and mount
   it on the Docker host, or copy/sync it there.
2. Set `SOUNDS_HOST_PATH` to that mount point on the Docker host.
3. Set `SOUNDS_PREFIX` to the folder path **as Kenku reports it**. Run
   `curl http://<kenku-ip>:3333/v1/soundboard` and look at a sound's `url`,
   e.g. `file:///home/me/Music/Sounds/Ship/door.mp3` gives
   `/home/me/Music/Sounds`. If some sounds show a different path to the same
   folder (e.g. `/home/...` and `/var/home/...` on Fedora Atomic), list both,
   comma-separated.

The browser only sends a sound id. The server looks up the path from Kenku's own
list and refuses anything outside `SOUNDS_PREFIX`. Sounds that aren't local
files (`http(s)` URLs) can't be previewed.

The **Preview volume** slider in the header scales each sound's Kenku volume. It
is saved in that browser and doesn't affect Kenku. (iOS ignores page volume
controls, so use the phone's volume buttons there.)

Some Discord soundboard `.ogg` files have timestamps that Kenku accepts but
Firefox rejects. Previews correct them on the fly; your files aren't changed.

## How it works

The browser talks only to this server; the server forwards to Kenku:

| App endpoint                   | Kenku endpoint                |
| ------------------------------ | ----------------------------- |
| `GET /api/soundboard`          | `GET /v1/soundboard`          |
| `GET /api/soundboard/playback` | `GET /v1/soundboard/playback` |
| `PUT /api/soundboard/play`     | `PUT /v1/soundboard/play`     |
| `PUT /api/soundboard/stop`     | `PUT /v1/soundboard/stop`     |

Also served by this app itself: `GET /api/activity` (recent plays) and `GET /embed` (the overlay).

The UI polls `/api/soundboard/playback` every 5s to keep the now-playing
highlight current, and pauses polling entirely while the tab is hidden (phone
locked / app backgrounded). Tapping a button refreshes playback immediately, so
your own actions never wait for the poll.

## Exporting sounds from Discord

`scripts/export-discord-sounds.mjs` downloads every soundboard sound from a
Discord server so you can add them to Kenku. Your bot must be a member of the
server; no special permissions are needed.

```bash
DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=... npm run export-discord-sounds
```

Sounds that have a Discord emoji are named like `Airhorn 📯.mp3`. The web remote
shows a trailing emoji in a sound's title large on its button, with the name as
the label, so you can also add one by hand by editing the title in Kenku.

Files land in `./discord-sounds` (or pass another folder as an argument).
Get the guild ID by enabling Developer Mode in Discord, then right-clicking the
server icon and choosing **Copy Server ID**.

## Troubleshooting

- **Connected, but "No soundboards found".** Kenku's remote only returns
  *soundboards* (and the sounds inside them). Make sure you have at least one
  Soundboard created in the Kenku app with sounds in it. If it's still empty
  right after launching Kenku, its remote view may not be ready yet —
  **restarting the Kenku app** fixes it. To see the raw response, run from the
  Portainer host: `docker exec kenku-web-remote wget -qO- http://<kenku-ip>:3333/v1/soundboard`.
- **Logs show `proxying to http://host.docker.internal:3333` after you set
  `KENKU_URL`.** The stack didn't pick up your variable. Confirm it's named
  exactly `KENKU_URL` in the Portainer stack, then **re-deploy the stack** (not
  just restart the container) so the compose file is re-read.
- **`502` / "Could not reach Kenku FM".** The container can't reach Kenku.
  Check, in order: Kenku's remote is enabled and bound to `0.0.0.0`; `KENKU_URL`
  points at the Kenku machine's LAN IP (not the phone's, not the Portainer
  host's); and the host firewall allows inbound `3333` (Windows Firewall often
  needs an allow rule). The `502` body's `detail` field distinguishes the cause:
  `ECONNREFUSED` = reachable but nothing listening on that address;
  `ENOTFOUND`/timeout = wrong IP or blocked.
- **Changes not showing on the phone.** The browser caches `app.js`/`styles.css`.
  Hard-refresh (pull-to-refresh, or close and reopen the tab) after redeploying.

## Notes & limitations

- **No auth.** Anyone on your LAN who can reach the app can control your
  soundboard. That's fine for a home network; don't expose port 8787 to the
  internet.
- **Soundboard only.** Kenku also exposes playlist (background music) endpoints;
  those aren't wired up here yet, but the proxy pattern extends to them easily.
- Soundboard background images only render if Kenku reports them as `http(s)`
  URLs; local file paths are skipped and the button shows its solid colour.
