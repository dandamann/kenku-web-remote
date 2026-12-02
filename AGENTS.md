# AGENTS.md

Notes for AI coding agents and new contributors. The README is for users; this file is for changing the code.
(`CLAUDE.md` just points here.)

## What this is

A small web remote for the [Kenku FM](https://www.kenku.fm/) soundboard. A Node server serves a mobile web page and
proxies to Kenku's remote API, plus a stream overlay (`/embed`) showing who played which sound, and optional Discord login.

- **Stack:** Node 20+ (ES modules, `"type": "module"`), Fastify 5, `@fastify/static`. No build step, no frontend framework:
  plain JavaScript and CSS in `public/`. Keep it that way, and don't add dependencies without a clear reason (the
  Discord and cookie code is hand-written on purpose).
- **Unofficial:** not affiliated with Kenku FM or Discord. Keep the README disclaimer.

## Layout

| Path | What it does |
| --- | --- |
| `server.js` | All routes and the login-required hook. Reads settings from environment variables. |
| `lib/activity.js` | Recent-plays store (in memory only), `cleanText`, `newEvent`. |
| `lib/auth.js` | Discord login: settings validation (`loadAuthConfig`), signed login cookies, Discord API calls. |
| `lib/opus.js` | Repairs broken Ogg Opus timestamps for in-browser previews. |
| `public/index.html`, `app.js`, `styles.css` | The main page. |
| `public/embed.html`, `embed.js`, `embed.css` | The OBS overlay. |
| `scripts/next-version.mjs` | Works out the next release number from commit messages (used by CI). |
| `scripts/export-discord-sounds.mjs` | Stand-alone helper to download a server's Discord soundboard sounds. |
| `test/*.test.js` | Tests (`node:test`). |
| `.github/workflows/docker.yml` | CI, automatic releases and image publishing. |
| `Dockerfile`, `docker-compose.yml`, `docker-compose.build.yml` | Container setup (see below). |

## Commands

```bash
npm install
npm start          # http://localhost:8787, needs KENKU_URL to reach a real Kenku
npm test           # node --test test/*.test.js
node scripts/next-version.mjs --dry-run   # what the next release would be
```

Tests start the real server as a child process against small stand-in servers for Kenku and Discord (random ports),
so they need no network, Kenku or Discord. Add tests the same way for any new route or setting. CI runs them on Node 20, 22 and 24.

## Conventions

- **Everything user-supplied is shown with `textContent`** (never `innerHTML`): names, sound titles, messages. Names and titles
  also go through `cleanText` on the server. Avatar addresses are only accepted from `https://cdn.discordapp.com/`.
- **The server decides who a player is.** With Discord login, the name comes from the login cookie and anything the browser
  sends is ignored. The typed name is only for when login is off or optional and nobody is logged in.
- **Settings are environment variables**, documented in the README tables and passed through in `docker-compose.yml`. Empty
  values count as unset. Add new settings in all three places, and validate them at startup with a clear error (see `loadAuthConfig`).
- **Hidden elements:** `styles.css` has a global `[hidden] { display: none !important; }`. Without it, any class that sets
  `display` (like `.who` or `.account`) overrides the `hidden` attribute. This has bitten us before.
- **No personal details in the repo:** no real hostnames, server IDs, tokens or Discord IDs. Use `example.com`-style
  placeholders in docs and tests. Secrets live in environment variables only; `.env` and `discord-sounds/` are git-ignored.
- **Keep the README in step** when you change a setting, URL option or behaviour.
- `/api/activity` and `/embed*` are public on purpose (OBS can't log in). With `REQUIRE_LOGIN`, only `/api/soundboard*` and
  `/api/audio*` are protected. `/api/config` deliberately doesn't expose the internal Kenku address.

## Commit messages drive releases

Every push to `main` is released automatically from the commit messages since the latest `vX.Y.Z` tag
(rules in `scripts/next-version.mjs`, table in the README):

| Message starts with | Release |
| --- | --- |
| `feat:` | minor (1.2.3 → 1.3.0) |
| `fix:`, `perf:`, `refactor:`, `build:`, `revert:`, or no prefix | patch (1.2.3 → 1.2.4) |
| `feat!:` / any type with `!`, or `BREAKING CHANGE:` in the body | major (1.2.3 → 2.0.0) |
| `docs:`, `ci:`, `chore:`, `test:`, `style:`, or `[skip release]` | none by themselves |

So **choose the prefix deliberately**: a `fix:` publishes a new public image. Use `docs:`/`ci:`/`chore:` for changes that
don't affect the running app. If you change `scripts/next-version.mjs`, update its tests and this table.

## Docker image and tags

- **Image:** `ghcr.io/dandamann/kenku-web-remote`, built for `linux/amd64` and `linux/arm64`, public. Free to host and download.
- **Tags:** version `1.2.3` is published as `1.2.3`, `1.2`, `1` and `latest`. The git tag (`v1.2.3`) and GitHub Release are
  created by the workflow. **`package.json`'s `version` is not kept in sync**: the git tag is the source of truth.
- **`docker-compose.yml`** uses `image: ...:latest`. **`docker-compose.build.yml`** is an override that adds `build: .`
  for building from source (`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`).
- **Dockerfile** is `node:24-alpine` and copies only `package.json`, `server.js`, `lib/` and `public/`. **If you add a runtime file
  or folder outside those, add a `COPY` line**, or the container will crash on start (the CI image check should catch it).

## CI and release workflow (`.github/workflows/docker.yml`)

Jobs: `test` (Node 20/22/24) and `image-check` (builds the image, starts it, requests a few pages), then `release`
(main pushes only: runs `next-version.mjs`; if a release is due, `gh release create` makes the tag and notes), then `publish`
(builds and pushes the multi-arch image to `ghcr.io`).

- **A tag created by the workflow's own token doesn't start another run** (a GitHub rule), so `publish` runs in the same
  run, after `release`. A tag pushed by hand (`v*`) or **Run workflow** also publishes. To republish a release whose image
  failed, run the workflow from that tag.
- Runs on a branch go one at a time (`concurrency`) so two quick pushes can't pick the same version.
- Actions are pinned by major version (`actions/checkout@v7`, `docker/build-push-action@v7`, and so on). Check current versions
  before bumping.
- Pushing changes to workflow files needs a token with workflow permission.
- A bad release has to be fixed by hand: delete the tag and GitHub Release, and re-point or remove the image tags if needed.

## Gotchas

- **Caching:** static files use `@fastify/static`'s default `Cache-Control: public, max-age=0`, but Cloudflare's default *Browser Cache TTL* rewrites it to 4 hours for
  static files, so users and OBS can run stale scripts after an update. The README tells people to set it to
  *Respect Existing Headers*. A code-side fix (version-tagged asset URLs) hasn't been built.
- **The overlay reloads itself** when its own files change (`checkForUpdate` in `embed.js`, once a minute). That check
  can't see a change a CDN is still hiding.
- **Discord login needs HTTPS.** Cookies are `Secure` when `PUBLIC_URL` is HTTPS, so login doesn't work from a plain
  `http://192.168.x.x` address. The redirect address registered with Discord must match `PUBLIC_URL` + `/auth/discord/callback` exactly.
- **`DISCORD_GUILD_ID` means two things:** the app's "members only" login setting, and the export script's server to download
  sounds from. They're read by different processes.
- **Recent plays are in memory** and cleared on restart. That's fine for one container; several copies would each have their own.
- **Login cookies can't be revoked one by one.** Changing `SESSION_SECRET` logs everyone out.
