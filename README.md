# BlackBarn Labs

Site for [blackbarnlabs.com](https://blackbarnlabs.com). Static HTML, CSS, and a little JavaScript, served by a Cloudflare Worker that also runs the Rosie chat at `/api/rosie`.

```
.
├── index.html                 Homepage
├── 404.html
├── privacy/index.html         Site privacy notice
├── privacy/<app>/index.html   App privacy policies (Rosette Lab, Arrr You Hungry)
├── support/<app>/index.html   App support pages
├── products/<product>/        Product pages (in development) with notify-me forms
├── apps/index.html            Apps page
├── log/index.html, feed.xml   Build log + RSS (drafts stay out of the feed and sitemap)
├── log/<thread>/index.html    Idea threads (rosie, sentry-turret, mycelium, openbci, greenhouse-capsule) with comments
├── notify/{thanks,sorry}/     No-JS result pages for the notify-me form (noindex)
├── comments/{thanks,sorry}/   No-JS result pages for the comment form (noindex)
├── admin/comments/            Chris's comment queue (noindex; useless without the secret token)
├── css/styles.css
├── js/main.js
├── js/rosie.js                Rosie chat widget
├── js/notify.js               Notify-me form (progressive enhancement)
├── js/comments.js             Draws approved comments + the comment form
├── js/comments-admin.js       The comment queue page
├── assets/                    logo.png (nav/widget mark), poster.jpg, og.jpg, favicons
├── src/worker.js              Worker: /api/rosie, /api/notify + static assets
├── src/notify.js              /api/notify handler (D1 binding NOTIFY_DB)
├── src/comments.js            /api/comments + /api/admin/comments handlers (same D1 binding)
├── migrations/                D1 schema: notify-me signups, log comments (not served)
├── src/porch-prompt.js        Rosie's porch system prompt
├── _headers                   Security headers, incl. Content-Security-Policy
├── _redirects
└── wrangler.toml              Worker + assets config (this is what deploys)
```

## Preview locally

```bash
npx wrangler dev
```

Open [http://localhost:8787](http://localhost:8787). This runs `src/worker.js` with the static files, `_headers` and `_redirects`, the same way production does. Rosie replies need `XAI_API_KEY` in `.dev.vars` (see `.dev.vars.example`); without it the widget shows "Porch dark".

## How it deploys (read this before touching anything)

The site is **one Cloudflare Worker with static assets**, not a Cloudflare Pages project.

- `wrangler.toml` sets `main = "src/worker.js"` (serves `/api/rosie` and adds security headers) and `[assets] directory = "."` (the HTML, CSS, JS and images in this repo).
- **It deploys automatically from `main`.** Cloudflare's Git integration builds every push to `main` and runs `wrangler deploy` with this `wrangler.toml`. To change the live site, merge to `main` and you're done.
- `functions/api/rosie.js` is a leftover from the old Pages setup. The Worker doesn't use it. The live Rosie code is in `src/worker.js`.

> **Warning: never run `wrangler pages deploy`.** It targets Cloudflare Pages, not this Worker, so it can't update the site. It would also create or overwrite a separate Pages project without the `/api/rosie` Worker.
>
> **Warning: don't deploy anything else under the Worker name `blackbarnlabs`.** That includes a hand-run `wrangler deploy` from another folder or branch, another project's `wrangler.toml` with `name = "blackbarnlabs"`, or a dashboard "Quick edit". Any of these replaces the Worker that serves the whole site and Rosie (`/api/rosie`). If you need a test copy, deploy it under a different name.

**Custom domain:** `blackbarnlabs.com` is attached to the Worker. `www.blackbarnlabs.com` is redirected to the apex by a Redirect Rule in the Cloudflare dashboard (Rules → Redirect Rules), not by this repo.

**Content-Security-Policy:** `_headers` allows the inline `<style>` blocks on the legal pages and the one `style=""` on `404.html` by their SHA-256 hash. If you edit either, recompute the hash and update `_headers`, or those styles will be blocked.

## Talk to Rosie (porch)

The public widget is the **porch** — Grok via xAI, not the iMac wall brain. Key never goes in the repo or the browser.

1. Create a key at [console.x.ai](https://console.x.ai).
2. Cloudflare project → **Settings** → **Variables and secrets** (Production):

   | Name | Value |
   | --- | --- |
   | `XAI_API_KEY` | your xAI key |
   | `XAI_MODEL` | `grok-4.5` (optional) |

3. Redeploy. **Talk to Rosie** should show status **Porch**.

The wall Rosie on the iMac stays local. Do not put `rosie_api_token.txt` here.

### Bench slips (messages for Chris)

Porch Rosie can leave a note (“tell Chris hi”, technical pointers). Those do **not** write into the wall brain.

Until KV is bound, slips show in **Workers → Logs** as `[BENCH]`. Optional later: Cloudflare KV binding `BENCH` + secret `BENCH_READ_TOKEN`, then `GET /api/bench?token=...`. Before binding `BENCH`, update `/privacy/` (notes would then be kept up to 90 days).

## Notify-me signups (`/api/notify`)

The product pages post to `POST /api/notify`, which stores `{email, product, ts}` in a Cloudflare D1 database bound as `NOTIFY_DB` (schema in `migrations/`). Until that binding exists, the endpoint answers `503` and the form says signups aren't switched on yet. Nothing sends email.

Binding `NOTIFY_DB` and publishing the matching `/privacy/` section must happen together. Don't bind it without the privacy update.

## Idea-thread comments (`/api/comments`)

Each page under `/log/<thread>/` has a comment form. Comments land in D1 (`NOTIFY_DB`, table `log_comments`, `migrations/0002_log_comments.sql`) as **pending**. Nothing is public until Chris approves it.

- **Public read:** `GET /api/comments?thread=<slug>` returns approved comments only. `js/comments.js` draws them with `textContent`.
- **Public write:** `POST /api/comments` (name 1–40, comment 2–1500). Same-origin only, hidden honeypot field, 3 tries per connection per 10 minutes (in memory, nothing saved), at most two links, and it pauses when 100 comments are waiting. Waiting and rejected comments are deleted after 90 days.
- **Moderation:** open `/admin/comments/` and paste the admin token. Approve, reject, delete, or reply as Chris (replies appear indented under the comment).
- **Secret:** `COMMENTS_ADMIN_TOKEN` (at least 24 random characters) as a Worker secret (Settings → Variables and secrets). Without it the admin API answers 503.
- **Adding a thread:** add the slug to `LOG_THREADS` in `src/comments.js` and to the `CHECK` in a *new* migration.

Publishing order (don't skip): apply the migration, set the secret, merge to `main` (the `/privacy/` comments section ships in the same commit). Until the migration exists the pages say comments "aren't switched on yet" and hide the form.

```bash
npx wrangler d1 migrations apply blackbarnlabs-notify --remote   # once, on purpose
npx wrangler secret put COMMENTS_ADMIN_TOKEN                     # on the deployed Worker
```
