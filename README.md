# Resane123 — گروه جهادی رسانه تراز انقلاب اسلامی

وب‌سایت عمومی قرارگاه + درگاه «سامانه جشنواره‌ها».
Persian, RTL, mobile-first, dependency-free front end, with a small server for the request forms.

| | |
|---|---|
| **Front end** | Static HTML + one design-system stylesheet + ES modules (no framework, no CDN) |
| **Server** | `server/index.mjs` — Node built-ins only: static files, public API, session-based request console |
| **Festival platform** | Separate project (`e3030136-sys/Resane12`), linked through `FESTIVAL_BASE_URL` |
| **Deployment** | Any static host (Liara), or Docker/nginx on an Iranian VPS — see `docs/DEPLOY-IRANSERVER.md` |
| **Font** | Vazirmatn (OFL), self-hosted variable `woff2`, subset by `unicode-range` |

---

## Quick start

```bash
npm run build                    # renders src/ → repository root (index.html, assets/…)
npm start                        # http://localhost:8080  (static + request API + console)
npm test                         # 160 automated checks (unit, build, content/a11y, API, admin, deploy)
npm run verify                   # build + test
npm run admin:hash -- "pass"     # scrypt hash for the request-console password
```

To use the console locally:

```bash
export ADMIN_PASSWORD_HASH="$(npm run --silent admin:hash -- "یک گذرواژه بلند" | sed -n 's/^ADMIN_PASSWORD_HASH=//p')"
npm start                        # → http://localhost:8080/admin.html
```

`npm run build` requires nothing but Node 22. `.env` is optional for development;
create it from `.env.example` when you want festival links or canonical URLs.

## Repository layout

```
src/
  pages/         page templates (<!--meta {…}--> front matter + shared partials)
  partials/      head, header/drawer, footer/bottom-nav, SVG icon sprite, scripts
  css/           01 tokens · 02 base · 03 layout · 04 components · 05 pages
  js/            app.js (shell) · forms.js (API forms) · admin.js (console) · festivals/workshops/…
  js/lib/        browser helpers (dates, digits) — unit tested in Node
  data/          site.json · festivals.json · workshops.json · gallery.json
shared/          tariffs.mjs — one price model for the browser bundle and the server
server/
  index.mjs      router + static allow-list
  runtime.mjs    env → runtime config (read-only filesystem aware)
  lib/           config · http · log · store (NDJSON) · security (sessions) · validation
  routes/        admin.mjs (request console API)
tools/           build.mjs (templating, hashing, sitemap) · render.mjs · screenshots.mjs (optional)
scripts/         admin-password.mjs (scrypt hash generator)
test/            unit · build · content/a11y · server/API · admin · store · deploy
deploy/          Caddyfile · nginx.conf · systemd unit · backup/restore · entrypoint
docs/            audit, design, API, festival integration, deployment, QA
legacy/site-v1/  the original archive exactly as received (reference only, not served)
```

The built pages (`index.html`, `festivals.html`, …) live in the repository root so a
static host can publish the folder as-is. **Do not edit the root HTML by hand** — edit
`src/` and rebuild; `npm test` fails if the two drift apart in a meaningful way
(unresolved placeholders, missing targets, banned patterns).

## Configuration

All environment-specific values come from variables (see `.env.example`):

| Variable | Purpose | Required |
|---|---|---|
| `FESTIVAL_BASE_URL` | Absolute URL of the festival platform (Resane12) | for real festival links |
| `SITE_URL` | Public origin of this site (canonical, Open Graph, sitemap) | recommended |
| `ADMIN_PASSWORD_HASH` | scrypt hash for the request console (`npm run admin:hash`) | for the console |
| `ADMIN_NAME` | Name shown in the audit trail | default `دبیرخانه` |
| `SESSION_SECRET` | Optional HMAC key for session cookies (32+ bytes) | optional (derived otherwise) |
| `SESSION_TTL_MINUTES` | Absolute session lifetime | default `480` |
| `SESSION_IDLE_MINUTES` | Idle timeout | default `60` |
| `APP_ENV` | `production` / `staging` / `development` / `test`; staging+production refuse to start without https + Secure cookies + a 32-char `SESSION_SECRET` | recommended |
| `COOKIE_SECURE` | Force the Secure cookie flag | auto from `SITE_URL` |
| `ADMIN_TOKEN` | Read-only bearer token for `GET /api/requests` (automation) | optional |
| `DATA_DIR` | Where submissions, status events and the audit trail are stored | default `./data` |
| `MAX_BODY_BYTES` | API body limit | default `16384` |
| `TRUST_PROXY_HOPS` | Trusted reverse proxies in front of the app | default `1` in Docker |
| `ALLOWED_ORIGINS` | Extra permitted origins for `POST /api/requests` | rarely needed |
| `SITE_ROOT` | Root of the built site (set by the image to `/app`) | container only |

`FESTIVAL_BASE_URL` is applied in three places so the artefact never contains a
temporary deployment URL:

1. **Build time** — `npm run build` writes absolute hrefs into the HTML.
2. **Runtime** — `server/runtime.mjs` rewrites `assets/js/runtime-config.js` and the
   static hrefs at container start, so one image serves staging and production.
3. **Browser** — `app.js` re-applies `data-festival-path` links from `runtime-config.js`
   as a final fallback.

When the variable is empty, the festival buttons point to `festivals.html` (an internal,
informative page) — never to a broken external host.

## Forms — what is real

Every public form posts JSON to `POST /api/requests` and the server validates it again:

| Form | Kind | Stored |
|---|---|---|
| درخواست رویداد میم‌رسانه | `mim-request` | yes, plus server-side cost estimate |
| ثبت‌نام کارگاه | `workshop-signup` | yes |
| عضویت هسته دختران فائرانه | `faeraneh-join` | yes |
| درخواست تهیه کتاب/فیلم | `library-order` | yes |
| باشگاه انسان‌رسانه (footer) | `newsletter` | yes |

Server behaviour: strict field whitelist, mobile normalisation, size limit (16 KB),
same-origin check, rate limiting (8 requests / 10 min / IP), Persian error messages,
reference code (`RS-…`) returned to the user and written to the store.
If the API is unreachable (e.g. static-only hosting), the UI says so explicitly and
offers a prefilled WhatsApp/telephone fallback — it never fakes a success message.

## Request console

`/admin.html` is the secretariat's inbox for the public forms: login with a password, then
search, filter (status, type, date), page through submissions, open one, and move it through
«جدید → در حال بررسی → نیازمند پیگیری / تأیید شده / رد شده / تکمیل شده».

* Status changes follow an explicit server-side policy (`new → reviewing → follow_up/approved/rejected`,
  `approved → completed`); terminal requests (`rejected`, `completed`) can only be reopened explicitly
  with a written reason, and every decision is append-only history — see
  [`docs/STATUS-WORKFLOW.md`](docs/STATUS-WORKFLOW.md).
* Concurrent decisions are safe: validation and append run inside a per-request critical section and
  the console sends `expectedStatus`, so a stale tab cannot overwrite a newer decision.
* Status transactions and the journal recovery pass share one FIFO reader/writer lock (transaction =
  shared slot, recovery = exclusive slot), so recovery can never settle a transaction that is still
  writing. No timeouts are involved and the lock order is fixed.
* Status changes are journaled (`intent → event → audit → done`). The event append is the commit
  point, so a failed audit write can never hide the real status: the API answers with the committed
  status plus `auditPending: true` and the journal replay finishes the audit line exactly once.
* Notes are validated on the server (`MIN_NOTE_LENGTH = 3` after trimming) for `rejected`,
  `follow_up` and every reopen, so the console cannot be bypassed with a hand-written request.
* Password is verified **server-side** (scrypt, 16k iterations); only a hash is stored in the env.
* The browser gets an opaque `HttpOnly`, `SameSite=Strict`, HMAC-signed session cookie — never a
  token, never the password. Every `PATCH` needs the per-session CSRF token (`x-csrf-token`)
  and a same-origin request.
* Five failed logins per IP per 15 minutes, `Retry-After` on lockout, and every attempt is audited.
* `ADMIN_TOKEN` (if set) can only **read** the list; it cannot change status, and it is never
  sent to the browser.
* Status changes are append-only events, so history and the audit trail survive; nothing is
  edited in place. See [`docs/API.md`](docs/API.md).

## Security posture

* No participant accounts on this site — identity and roles live in Resane12. The only
  credential here is the secretariat console (hashed password + server-side session).
* Static-first CSP (`script-src 'self'`, no `unsafe-inline`), `frame-ancestors 'none'`,
  `nosniff`, HSTS, referrer and permissions policies.
* Strict static allow-list: only root `*.html`, `robots.txt`, `sitemap.xml` and `/assets/**` are
  served — sources, tests, docs, `.git`, `.env` and the data directory answer `404`.
* Request store is append-only NDJSON with `600` permissions, outside the web root; every write is
  `datasync`-ed before the API answers `201`.
* Secrets only via environment variables; nothing is committed.
* The previous client-side “admin panel” (localStorage) and the mock Shaparak payment
  gateway were removed — see `docs/AUDIT.md`.

## Documentation

* [`docs/API.md`](docs/API.md) — every endpoint, payload, status code and storage decision.
* [`docs/STATUS-WORKFLOW.md`](docs/STATUS-WORKFLOW.md) — allowed status transitions, reopening, note rules and the durability journal.
* [`docs/AUDIT.md`](docs/AUDIT.md) — what was inspected, every defect found, what was fixed, what remains.
* [`docs/DESIGN.md`](docs/DESIGN.md) — design system, mobile-first rules, RTL notes.
* [`docs/FESTIVAL-INTEGRATION.md`](docs/FESTIVAL-INTEGRATION.md) — the سامانه جشنوارهها section and its data file.
* [`docs/DEPLOY-IRANSERVER.md`](docs/DEPLOY-IRANSERVER.md) — staging plan for IranServer (nothing has been purchased or deployed).
* [`docs/QA-REPORT.md`](docs/QA-REPORT.md) — executed vs. not-executed checks, with commands and results.
* [`docs/MOBILE-QA.md`](docs/MOBILE-QA.md) — viewport checklist for manual sign-off.
* [`docs/RESANE12-AUDIT.md`](docs/RESANE12-AUDIT.md) — review of the festival platform (read-only from this repository).

## Browser support

Chromium/Edge, Firefox and Safari, current and previous major versions. The site degrades
gracefully without JavaScript (navigation, content, festival links and forms' labels remain
usable); `<dialog>`, `:has`-free CSS and logical properties are used, with fallbacks where
cheap.
