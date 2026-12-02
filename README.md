# kenku-web-remote

A mobile web remote for the [Kenku FM](https://www.kenku.fm/) soundboard. Run it on your home
network, open it on your phone, and tap your soundboard buttons during a session.

> **Unofficial.** This is a community project. It isn't made by, affiliated with or endorsed by
> Kenku FM or Discord.

## Features

- **Soundboard buttons on your phone:** tap to play, tap again to stop, and **Stop all**. The sound
  that's playing is highlighted.
- **Favourites:** star the sounds you use most to get a quick row at the top.
- **Previews:** audition a sound in your own browser without playing it for the table (needs a little setup).
- **Stream overlay for OBS:** `/embed` shows who played which sound, with options for colours, count and timing.
- **Discord login (optional):** players log in with Discord, the overlay shows their server nickname and picture,
  and you can limit the soundboard to the members of one Discord server.
- **No database:** a single small Node container, with no packages to install beyond Fastify.

> **Read this before putting it on the internet.** By default there is **no login**: anyone who can
> reach the app can play and stop your sounds. That's fine on a home network. If you share it outside
> your network, for example through a tunnel, set up [Discord login](#discord-login-optional) first.

The app is a tiny Node/Fastify server that serves a mobile-first web UI **and
proxies** to Kenku FM's remote API. The proxy matters: Kenku's remote server
sends no CORS headers, so a phone browser can't call it directly — the container
talks to Kenku, the phone only talks to the container.

## Quick start

1. [Enable the remote in Kenku FM](#prerequisites-enable-the-kenku-remote) and note your computer's LAN IP.
2. On the machine that will run the app, make a folder and download the compose file into it:

   ```bash
   mkdir kenku-web-remote && cd kenku-web-remote
   curl -fsSLO https://raw.githubusercontent.com/dandamann/kenku-web-remote/main/docker-compose.yml
   ```

3. Tell it where Kenku is, then start it:

   ```bash
   echo 'KENKU_URL=http://192.168.1.20:3333' > .env   # your Kenku machine's address
   docker compose up -d
   ```

4. Open `http://<that-machine>:8787` on your phone.

`KENKU_URL` is the only setting you must change. The rest are in [Configuration](#configuration). Add them as
extra lines in the same `.env` file, for example `SOUNDBOARDS=Combat,Ambience`. (To change the port, edit the
`ports:` line in `docker-compose.yml`, e.g. `"9000:8787"`.)

The image is published to GitHub Container Registry, built for both `amd64` and `arm64` (e.g. a Raspberry Pi).
`docker-compose.yml` uses `:latest`. To stay on a version, use a number such as `:1.2`. To update, pull the new
image and restart (`docker compose pull && docker compose up -d`; in Portainer, re-deploy the stack with
*Re-pull image* on).

**To build from source instead** (for example to try your own changes), clone the repo and run:

```bash
git clone https://github.com/dandamann/kenku-web-remote.git
cd kenku-web-remote
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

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
   [`docker-compose.yml`](./docker-compose.yml) (or point it at this Git repo). It pulls the published image.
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
npm test   # runs the tests; no Kenku or Discord needed
```

## Configuration

| Variable    | Default                            | Description                             |
| ----------- | ---------------------------------- | --------------------------------------- |
| `KENKU_URL` | `http://host.docker.internal:3333` | Base URL of the Kenku FM remote server. |
| `SOUNDBOARDS` | _(all)_                          | Comma-separated soundboard titles to show, e.g. `Combat,Ambience`. Case-insensitive; unset shows everything. |
| `SOUNDS_PREFIX` | _(off)_                         | The sounds folder as Kenku reports it, e.g. `/home/me/Music/Sounds`. Comma-separate several names for the same folder. Enables in-browser previews. |
| `SOUNDS_HOST_PATH` | `./sounds`                    | Where that folder is mounted on the Docker host. Mounted read-only at `/sounds`. |
| `BARDIC_URL` | _(off)_                          | Full `http(s)://` address of another app to link to from a bottom bar. (It was written for a Bardic Inspiration tracker.) |
| `PORT`      | `8787`                             | Port the web app listens on.            |
| `HOST`      | `0.0.0.0`                          | Interface the web app binds to.         |

Discord login has its own settings, listed in [Discord login](#discord-login-optional).

## Stream overlay (OBS)

`/embed` is a view-only page with a transparent background that shows who played which sound:
"Dan played Fireball 🔥". In OBS, add a **Browser** source with the URL `https://<your-app>/embed`
and a size of about 500 × 250.

The name comes from the **Your name** box at the top of the main page. It's saved in that
browser, so each person enters it once per device. Without a name, plays show as "Someone".
Names aren't verified, so anyone can type any name. Only plays that Kenku accepted are shown,
not stops, previews or failures.

The **🔗** button in the header copies the overlay link. Over plain HTTP (other than localhost),
browsers block copying, so the link is shown in a box to copy by hand.

| URL | Result |
| --- | --- |
| `/embed` | The last 3 plays, each shown for 10 seconds |
| `/embed?count=5` | Up to 5 at once (1 to 10) |
| `/embed?seconds=20` | Keep each play up for 20 seconds (1 to 300) |
| `/embed?refresh=1` | Check for new plays every second (default 2, up to 60) |
| `/embed?background=00ff00` | Page colour (transparent by default) |
| `/embed?card=000000cc` | Colour of the box behind each play |
| `/embed?avatars=off` | Hide Discord pictures (shown only for logged-in players) |

Colours are hex **without** `#` (3, 4, 6 or 8 digits), or a name such as `green`. Combine options with
`&`, e.g. `/embed?count=5&seconds=20`. The overlay reloads itself when a new version is deployed.

Recent plays are kept in the server's memory (the newest 20), so they're cleared when the
container restarts. That doesn't matter for an overlay, which only shows the last few seconds.
This works with a single container; running several copies would give each its own list.

## Discord login (optional)

With Discord login, people click **Log in with Discord** and the overlay shows their server nickname
(and picture) instead of a name they typed. It can also keep strangers out of the soundboard.
Without it, the app works as before, with the **Your name** box.

**Set up Discord** (you can use the Discord application that Kenku FM's bot already uses, or make a new one):

1. In the [Discord developer portal](https://discord.com/developers/applications), open the application and go to **OAuth2**.
2. Add a **redirect**: `https://<your-soundboard>/auth/discord/callback` (it must match exactly).
3. Copy the **Client ID** and **Client Secret**. The client secret is not the bot token. Keep it private.
4. To limit logins to one server: in Discord, turn on Developer Mode (Settings > Advanced), right-click the server
   and choose **Copy Server ID**.

**Set these variables** (in Portainer's stack environment, not in the repo):

| Variable | Description |
| --- | --- |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | From the OAuth2 page. |
| `SESSION_SECRET` | A long random string, at least 32 characters (`openssl rand -hex 32`). Changing it logs everyone out. |
| `PUBLIC_URL` | The address people use, e.g. `https://kenku.example.com`. Used for the redirect. |
| `DISCORD_GUILD_ID` | _(optional)_ Only members of this Discord server can log in. Without it, any Discord account can. |
| `REQUIRE_LOGIN` | _(optional)_ `true` (the default once login is set up) means only logged-in people can use the soundboard. `false` makes login optional: anyone can play with a typed name, and logging in replaces it with their Discord name. |
| `SESSION_DAYS` | _(optional)_ How long a login lasts, 1 to 90 (default 7). |

The first four turn login on. Setting only some of them, or `REQUIRE_LOGIN=true` / `DISCORD_GUILD_ID` without them, stops the app
starting, with a message saying what's missing.

- **Nicknames:** with `DISCORD_GUILD_ID`, people are asked for permission to see their membership of servers. It's used to check
  they're in your server and to read their nickname there, and nothing else is kept. Without it, the Discord display name is used.
- **Logins last until they expire:** someone who leaves the server can keep playing until their login runs out.
  Use a shorter `SESSION_DAYS` if that matters, or change `SESSION_SECRET` to log everyone out.
- **Use the HTTPS address:** login cookies are marked secure when `PUBLIC_URL` is HTTPS, so logging in from
  `http://192.168.x.x:8787` won't work. Use the public address.
- **Stays public:** the overlay (`/embed`) and the list of recent plays, because OBS can't log in. The page itself loads
  for everyone, so it can show the login button.
- **Overlay pictures:** logged-in people's Discord pictures show on the overlay. Add `avatars=off` to the overlay link to hide them.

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

Also served by this app itself: `GET /api/activity` (recent plays), `GET /embed` (the overlay), `GET /api/me`
(login status) and, with Discord login, `/auth/discord`, `/auth/discord/callback` and `POST /auth/logout`.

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

(This script's `DISCORD_GUILD_ID` is separate from the login setting of the same name. It's only read when you
run the script, so you can use a different server here.)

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
  If the app is behind **Cloudflare**, its *Browser Cache TTL* can make browsers keep scripts for up to
  4 hours, whatever this app asks for. In the Cloudflare dashboard, go to **Caching > Configuration** and set it
  to **Respect Existing Headers**. This also affects an OBS overlay that doesn't pick up an update.

## Notes & limitations

- **No auth unless you set up Discord login** (see above). Without it, anyone who can reach the app can control your
  soundboard. That's fine for a home network; don't expose port 8787 to the internet unless login is on
  and required, and serve it over HTTPS.
- **Soundboard only.** Kenku also exposes playlist (background music) endpoints;
  those aren't wired up here yet, but the proxy pattern extends to them easily.
- Soundboard background images only render if Kenku reports them as `http(s)`
  URLs; local file paths are skipped and the button shows its solid colour.

## Releases (maintainers)

A GitHub Actions workflow tests every change and checks that the Docker image starts. Releases are automatic:
when you push to `main`, it looks at the commit messages since the latest `vX.Y.Z` tag and, if something
needs releasing, picks the next version, creates the tag and a GitHub Release, and publishes the image as
`1.2.3`, `1.2`, `1` and `latest` (no release is made if the tests or image check fail).

| Commit message starts with | Effect |
| --- | --- |
| `feat:` | New minor version (1.2.3 → 1.3.0) |
| `fix:`, `perf:`, `refactor:`, `build:`, `revert:`, or no prefix | New patch version (1.2.3 → 1.2.4) |
| `feat!:` (or any type with `!`), or `BREAKING CHANGE:` on a line of the message body | New major version (1.2.3 → 2.0.0) |
| `docs:`, `ci:`, `chore:`, `test:`, `style:`, or `[skip release]` anywhere in the message | No release by themselves |

The biggest change since the last tag wins. To see what the next push would do, run
`node scripts/next-version.mjs --dry-run`.

- **Publishing by hand** still works: push a tag such as `git tag v2.0.0 && git push origin v2.0.0`, or use
  **Run workflow** in the Actions tab (from a tag, it publishes that version; from a branch, it publishes an
  image named after the branch).
- **If a release's image fails to publish**, the tag already exists. In the Actions tab, use **Run workflow** and
  choose that tag under *Use workflow from*.
- **Package visibility:** the first published image of a new repository may start private. Check it under your GitHub
  profile's **Packages** (package settings > change visibility). Pushing to GitHub's registry is free for public images,
  and so is downloading them, at the time of writing.
- A wrong release can't be undone automatically: delete the tag and GitHub Release by hand.

## Licence

[MIT](./LICENSE)
