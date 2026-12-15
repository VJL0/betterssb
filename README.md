# BetterSSB

A website and a Chrome extension that make Ellucian Self-Service Banner (SSB) registration easier for Temple University students. Class search, DARS and the Banner pages are Temple's, and instructor ratings come from Temple's Rate My Professors page. Start on the website as a guest: search sections, build a schedule, plan your terms and read your degree audit. Add the extension to bring live Banner data onto those pages, auto-register when your registration time starts, and see ratings, seats and your plan on Banner's own pages.

Everything is saved on your device. Signing in with Google is only for the seat tracker's emails; syncing your plans across devices is a later phase.

## Features

| Feature              | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Search**           | Every section of a term from Banner's public class search, with Rate My Professors ratings, live seats and filters. Add sections to your plan, with an undo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Schedule builder** | Tries every section of the courses in your plan (every page of them) and counts every conflict-free week, with sections at the same times as one week you pick an instructor in. A course takes one section of each part (either format of its lecture, plus its lab, never a lecture-only section that skips it), and half-term courses and one-off meetings only clash on their dates. Rules set days (weekends when a course meets then), hours, campus, waitlists and online sections; reserved seats and sections the department closed don't count as open. Weeks you can register for now rank first, then by fit, fewer days on campus and shorter days, and each full or nearly full section names its fallback. Save one to the plan, add its CRNs to auto-register or export it as `.ics`. |
| **Semester planner** | Your terms side by side, the credits planned, what your audit still needs and a projected finish.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Records**          | Your degree audit and transcript, one tab each, which the planner and the advisor read. The audit runs through the extension (or reads an uploaded audit) and shows each requirement's progress; the transcript PDF shows your courses by term, GPA and what each counts toward. **Try other grades** changes past grades or sets expected ones for courses in progress, and says what average a target GPA needs; none of it is saved.                                                                                                                                                                                                                                                                                                                                                               |
| **AI advisor**       | Ask about your plan, audit and transcript. You choose which of them the advisor can see.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Auto-register**    | Add CRNs, pick a time, arm it; the extension keeps the computer awake and submits them with your Banner sign-in when registration opens, trying again every 2 seconds for a minute if Banner isn't open yet or errors. A laptop must stay open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Seat tracker**     | Signed in, enter a full section's CRN on the Seats page; you get an email at your Google address when a seat opens, and the page lists the classes it's waiting on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **On Banner pages**  | A Rate My Professors rating before each instructor on Banner's class search. One setting turns it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Popup**            | Your Banner sign-in, when auto-register is set to run, a button to the website, and every request the extension sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Architecture

```
betterssb/
├── apps/
│   ├── web/           # Website (Next.js App Router + React 19 + TanStack Query)
│   │   └── src/
│   │       ├── app/                   # Routes: layouts, pages, metadata, sitemap, error and 404
│   │       ├── features/              # One folder per page: search, schedule, plan, audit…
│   │       ├── components/ · hooks/   # Shared across pages; components/shell is the header and its menus
│   │       └── lib/                   # Local store, extension bridge client, config
│   │
│   ├── extension/     # Chrome extension (WXT + React + TypeScript)
│   │   ├── entrypoints/
│   │   │   ├── background.ts          # Service worker: Banner calls, DARS, auto-register alarms
│   │   │   ├── content/               # Injected into Banner pages
│   │   │   │   ├── index.tsx          # Content script entry (Banner overlay)
│   │   │   │   └── overlay/           # Instructor ratings (shadow roots)
│   │   │   ├── web-bridge.content.ts  # The website ↔ extension bridge
│   │   │   └── popup/                 # Extension popup
│   │   ├── lib/                       # Banner client, results reader, storage, messaging
│   │   └── hooks/                     # React hooks shared by the popup and overlay
│   │
│   └── api/           # API server (FastAPI + Python 3.14)
│       └── app/
│           ├── api/                   # App router & shared route dependencies
│           ├── modules/               # Per-feature routers, services, schemas, external clients
│           ├── core/                  # Config, database, security, errors, OpenAPI
│           └── shared/                # Cross-cutting schemas
│
└── packages/
    ├── api-client/    # TypeScript client generated from the API's OpenAPI schema (Hey API)
    ├── shared/        # Banner and local-store types and pure domain logic, with Vitest tests
    ├── typescript-config/  # The base tsconfig every package extends
    └── ui/            # shadcn/ui (Base UI) components, product components and the Tailwind theme
```

### How It Works

1. **Website** — Where students do the real work, in three groups in the top bar: search, schedule builder and planner ("Planning"), auto-register setup and the seat tracker ("Registration"), then records and the advisor ("Your degree"). Below 1024 px the page links move into a menu; settings sit in the gear menu. Guests use all of it but the seat tracker, which emails their Google address; data is saved in the browser (IndexedDB), or in the extension once it's installed.
2. **Popup** — The extension's front door. Until the student agrees to its data disclosure (`lib/data-consent.ts`, which the Chrome Web Store's User Data Policy requires), it shows only that, a "!" badge marks the icon, the background answers no request and the Banner overlay stays off. After that: one line on what it does, whether you're signed in to Banner (with a sign-in button when you're not, and a sign-out button when you are), when an armed auto-register run is set for, **Open BetterSSB**, and every request the extension sent, with no filter (method, endpoint, status, site and time; repeats within five minutes are one row with a count). Everything else, disarming included, is on the website; Chrome notifications cover a finished or failed run and a sign-out while armed.
3. **Content Script** — Runs only on Temple's Banner registration pages (`https://prd-xereg.temple.edu/StudentRegistrationSsb/*`; the URLs live in `apps/extension/lib/temple-urls.ts`). It hosts the Banner overlay, and while auto-register is armed it restarts the page's own idle-logout timer so an open Banner tab can't end the session. The overlay reads Banner's class search results grid (Browse Classes, Plan Ahead, Find Classes) and adds a Rate My Professors score before each instructor. Each rating renders in its own shadow root, so Banner's styles and ours never mix; one setting ("Show ratings on Banner" in the website's settings) turns it off.
4. **Web bridge** — A content script on the website's origin that passes a fixed list of requests between the page and the extension (`packages/shared/src/lib/bridge.ts`): the shared store, Banner status and sign-in, the DARS audit, the transcript, the auto-register queue and arming, and Banner registration terms and plans. Anything else is dropped. Its `matches` are the website's origin (`WXT_WEB_ORIGIN`) and nothing else.
5. **Background Service Worker** — Rating lookups for the Banner overlay, Banner calls made with the student's cookies (registration terms and plans, the transcript from Banner Self-Service, the auto-register submit; no Banner tab needed), DARS audit runs (no DARS tab needed), the Banner sign-in check (which, while a run is armed, also keeps the session alive), the Banner sign-in tab the website and popup open (closed once the student is signed in, back on the tab that opened it), auto-register (queue, arming checks, the one-shot alarm, a keep-awake while armed, retries, notifications) and `chrome.storage`. Every request the extension sends goes through `lib/logged-fetch.ts`: Banner and DARS with the student's sign-in, and the BetterSSB API's rating lookups, whose client takes it as its `fetch`. It logs each one's method, URL and status to the `requestLog` store document for the popup; Banner's cache-buster and session-id parameters and DARS's `crossApp` (which carries the student's ID) are dropped, repeats within five minutes become one entry with a count, and only the last 500 are kept. Bodies, headers and cookies are never logged.
6. **Backend API** — A proxy for Banner's public class search (terms, subjects, sections; cached in Redis, where a search stays fresh for a minute, one request at a time asks Banner again, and the last answer stands in while Banner isn't responding), Rate My Professors ratings (Temple's roster in Redis, matched by name in memory and re-synced in the background when a lookup finds it a day old, with `wait_until` keeping the Vercel Function alive until the sync ends), the schedule builder (`app/modules/schedule`: it loads a plan's sections from that search, applies the rules, ranks every conflict-free week and counts them, so the website only shows and re-ranks them), DARS audit and transcript parsing, and the advisor chat.

**Local-first data.** Settings, plans per term, the stored audit and transcript, advisor threads and the extension's request log are documents in one store (`packages/shared/src/types/store.ts`). The website keeps them in IndexedDB; with the extension installed, `chrome.storage.local` is the single copy, which the website reaches through the bridge (anything saved locally first is merged in once). The popup and the overlay read the same documents.

**Where each feature lives**

| Feature                           | Website        | Popup        | Content (Banner)  |
| --------------------------------- | -------------- | ------------ | ----------------- |
| Term and major                    | Yes            |              |                   |
| Search, schedule builder, planner | Yes            |              |                   |
| Degree audit, transcript, advisor | Yes            |              | DARS run          |
| Auto-register                     | Set up and arm | When it runs | Submits the batch |
| Ratings on Banner pages           | On/off setting |              | Yes               |
| Banner sign-in and requests sent  |                | Yes          |                   |

## Tech Stack

| Layer               | Technology                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Website Framework   | [Next.js](https://nextjs.org) 16 App Router; every page is prerendered as static HTML                                                            |
| Extension Framework | [WXT](https://wxt.dev) v0.21                                                                                                                     |
| UI                  | React 19, TypeScript, Tailwind CSS 4, shadcn/ui on Base UI                                                                                       |
| State               | Local-first store: IndexedDB on the website, `chrome.storage.local` in the extension, shared through the web bridge; TanStack Query for API data |
| Backend             | FastAPI, Python 3.14                                                                                                                             |
| Database            | PostgreSQL 18 (Docker), SQLAlchemy 2                                                                                                             |
| Cache               | Redis 8 (Docker), short-lived data only                                                                                                          |
| Auth                | Google OAuth 2.0 / OpenID Connect (Authlib), server-side sessions                                                                                |
| AI / LLM            | Gemini API                                                                                                                                       |
| RMP Data            | Rate My Professor GraphQL API                                                                                                                    |

## Getting Started

### Prerequisites

- **Node.js** ≥ 24 and **pnpm** ≥ 12
- **Python** ≥ 3.14 and **uv** (Python package manager)
- **Docker** and **Docker Compose** (for PostgreSQL and Redis)
- A Chromium-based browser

### Setup

```bash
pnpm install                          # JS dependencies for every workspace package
cd apps/api
cp .env.example .env                  # then fill in your secrets
uv sync                               # Python dependencies (pnpm doesn't install these)
docker compose up -d                  # PostgreSQL on 5432, Redis on 6379
uv run alembic upgrade head           # create/update the database schema
```

Redis holds short-lived data only (caches, locks, OAuth state). It runs with persistence off, so its data is gone after a restart — set a TTL on every key and keep anything durable in Postgres.

### Running

From the repo root, with Docker running:

```bash
pnpm dev     # Postgres + Redis, API on :8000, web on :3000, extension → apps/extension/.output/chrome-mv3-dev
pnpm lint    # ESLint + Ruff
pnpm test    # pytest + Vitest
pnpm format  # Prettier + Ruff
```

Run a subset with `pnpm turbo dev --filter=api --filter=web`. Migrations aren't part of `dev`; run `uv run alembic upgrade head` in `apps/api` after pulling new ones.

In production, run migrations, then start Uvicorn without `--reload`:

```bash
uv run alembic upgrade head
ENVIRONMENT=production uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 4 --no-server-header
```

Behind a load balancer or reverse proxy, set `FORWARDED_ALLOW_IPS` to the proxy's address so client IPs are read from `X-Forwarded-For`. `WEB_CONCURRENCY` can replace `--workers`.

The API adds `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'` to every response ([OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html#security-headers)). Set `Strict-Transport-Security` at the HTTPS proxy, where it also covers the web app's pages. `--no-server-header` drops Uvicorn's `Server` header.

The app never creates tables itself. After changing a model, generate a migration with `uv run alembic revision --autogenerate -m "..."`, review it, and commit it. Run `alembic upgrade head` as a deploy step before starting the new version.

Build the website and serve it with Next.js; every page is prerendered, so `next start` serves static HTML:

```bash
SITE_URL=https://betterssb.example API_ORIGIN=http://localhost:8000 pnpm --filter web build
pnpm --filter web start   # :3000
```

### Deploying to Vercel

The root `vercel.json` deploys the website and the API as one Vercel project with [services](https://vercel.com/docs/services): `/api/*` goes to the `api` service (FastAPI, `app.main:app`) with its path unchanged, and everything else to `web` (Next.js). Both share one domain, so the API stays same-origin and needs no CORS. Vercel routes `/api` before a request reaches Next, so `API_ORIGIN` and Next's `/api` proxy only matter locally. The extension, the seat tracker and the mock Ellucian API aren't part of it.

Set these in the project's environment variables:

- The API's variables from `apps/api/.env.example`, with `ENVIRONMENT=production`, `REDIS_URL` pointing at hosted Redis, `FRONTEND_URL=https://<domain>` and `GOOGLE_REDIRECT_URI=https://<domain>/api/auth/google/callback`.
- `SITE_URL=https://<domain>` for the website.
- Sentry: `SENTRY_DSN` (project `betterssb-api`), `NEXT_PUBLIC_SENTRY_DSN` (project `betterssb-web`) and `SENTRY_AUTH_TOKEN`, a Sentry organization token the web build uses to upload source maps and create the release. Without the token, builds still pass but browser stack traces stay minified and no release is created. Both apps report only in production, tagging events with the environment and the deployed commit as the release. The web build creates that release in both projects, records the deploy and, on production deploys, attaches the commits, which needs Sentry's GitHub integration with this repository added.

Postgres uses two connection strings, which Neon's Vercel integration sets for you:

| Variable                | Purpose                                                    |
| ----------------------- | ---------------------------------------------------------- |
| `DATABASE_URL`          | The FastAPI app's SQLAlchemy engine, through Neon's pooler |
| `DATABASE_URL_UNPOOLED` | Alembic migrations and database administration, direct     |

Neon's PgBouncer runs in transaction mode, which migration tools may not support, so Alembic uses the direct connection and falls back to `DATABASE_URL` when it's unset. Neon's `postgresql://…?sslmode=require&channel_binding=require` strings can be pasted as-is: the API switches them to asyncpg and maps `sslmode` to asyncpg's `ssl`. asyncpg has no channel binding, so that parameter is dropped.

Production builds run migrations themselves. The API's `[tool.vercel.scripts]` build (`apps/api/scripts/vercel_build.py`) runs `alembic upgrade head` with `DATABASE_URL_UNPOOLED` after Vercel installs dependencies and before the new version goes live, so a failed migration fails the deploy and the previous version keeps serving. Preview builds skip it, so a pull request never changes production's schema before it's merged. The script needs Vercel's system environment variables (`VERCEL_ENV`) exposed to the build, which is the default.

The old version keeps serving while the migration runs, so keep each migration compatible with the code before it: add tables and nullable or defaulted columns first, and drop or rename old ones in a later release. To fix a bad migration in production, add a new one rather than downgrading.

CI's `migrations` job (`.github/workflows/ci.yml`) applies every migration to an empty Postgres 18, runs `alembic check` so a model change without a migration fails, then rolls everything back and applies it again. Two migrations from different branches (two heads) also fail there.

### Loading the Extension Manually

1. Run `pnpm dev` (or `pnpm build` for a production bundle) in `apps/extension/`.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Click **Load unpacked** and select `apps/extension/.output/chrome-mv3-dev` (or `apps/extension/.output/chrome-mv3` for `pnpm build`).

## Development

- **Hot reload** — `pnpm dev` in `apps/extension/` watches for changes and reloads the extension automatically.
- **API docs** — Visit `http://localhost:8000/docs` for the interactive Swagger UI.
- **Monitoring** — Production deployments send [Sentry](https://victor-0z.sentry.io) unhandled errors, sampled traces with profiles, and logs (Python `logging` at INFO and up; console warnings and errors on the website). The website reports from `src/instrumentation.ts` (server and edge), `src/instrumentation-client.ts` (browser) and its error boundaries; the API from `app/core/monitoring.py`. Session Replay records only sessions that hit an error or send feedback. "Send feedback" in the settings menu, the phone menu and the error page opens Sentry's feedback form (`src/lib/feedback.ts`), without screenshots. Each advisor reply is a `gen_ai.chat` span with the model that answered and its token counts (`app/modules/chatbot/client.py`), and every reply is traced. Request bodies, local variables, prompts and PII stay out, since they carry transcripts and audits. Development runs and tests never report, even with a DSN set. The website uses its Next.js mode (`NODE_ENV`), and the API uses `ENVIRONMENT`; each reports only in `production`.
- **Errors** — API errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details (`application/problem+json`) with `type`, `title`, `status`, and an optional user-safe `detail`; validation errors add an `errors` list. Raise `HTTPException` in endpoints; `app/core/errors.py` formats it. Sign-in failures redirect to the frontend with `?auth_error=` instead.
- **Routes** — Resources are plural kebab-case nouns, and what identifies one goes in the path: a section is `/api/classes/terms/{term}/sections/{crn}`, since a CRN names a section only within its term, and a Bulletin's lists sit under `/api/bulletins/{year}`. Query parameters (camelCase, like the JSON) filter, page and search. Work that isn't reading or changing a resource is a custom method, `POST /collection:verb` ([AIP-136](https://google.aip.dev/136)): `/api/schedules:generate`, `/api/transcripts:parse`. The seat check, which sends email, is `POST /api/seat-watches:check`, since a GET must be safe (RFC 9110 §9.2.1). Sign-in starts at `/api/auth/google` and returns to `/api/auth/google/callback`, as in Passport.js. Lists answer a JSON object named for what they hold (`{"terms": [...]}`), never a bare array, so fields can be added; the section search pages with an opaque `cursor` and answers `nextCursor`, null on the last page. Data that's the same for everyone and fine a while old, the Bulletin and ratings (`app/core/http_cache.py`), answers `Cache-Control: public` with `max-age` for browsers and `s-maxage` for Vercel's CDN; everything else is `no-store`. Banner's class data is `no-store` too: its only cache is the API's, in Redis, so a refresh always gets the newest seats it has. Creating answers `201` with a `Location`; an upstream timeout is `504` and its other failures `502`. `GET /api/health` answers `{"status": "pass"}` as `application/health+json`. There's no version in the path, and a renamed route keeps no alias at its old path.
- **Type safety** — API types come from the generated `@workspace/api-client` (see API Client); Banner and local-store types live in `@workspace/shared`.

## API Client

The web app and the extension call the API through `@workspace/api-client`, generated by [Hey API](https://heyapi.dev) (`@hey-api/openapi-ts`) from `apps/api/openapi.json`: TypeScript types for every schema, a Fetch SDK (`listTerms()`, `searchSections()`…) and TanStack Query options (`@workspace/api-client/query`). Don't edit `packages/api-client/src/generated`.

After changing an endpoint or schema in `apps/api`:

```bash
pnpm api:generate   # writes apps/api/openapi.json, then regenerates the client from it
```

Commit both. CI fails if either is out of date, and `apps/api` has a test that fails when `openapi.json` doesn't match the code. Operation IDs are the route function names, so renaming a route function renames its SDK function. Errors come back as RFC 9457 problem details; the client turns them into `ApiError` (with `status` and a `message` safe to show) or `NetworkError`.

## Environment Variables

The application has two environments: `production` and `development`.

- **Website:** Next.js selects development for `pnpm dev` and production for `pnpm build` / `pnpm start`.
- **Extension:** WXT selects development for `pnpm dev` and production for `pnpm build`.
- **API:** `ENVIRONMENT` accepts only `production` or `development`. It defaults to development locally and uses `VERCEL_ENV` on Vercel when unset. Set `ENVIRONMENT=production` on other production hosts.

Test runners use development application settings. Keep local values in `.env`; provide production values through the deployment host (or `.env.production` for web and extension builds).

Copy `apps/api/.env.example` to `apps/api/.env` and fill in:

```env
ENVIRONMENT=development
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/postgres
DATABASE_URL_UNPOOLED=         # Optional direct connection for Alembic; defaults to DATABASE_URL
REDIS_URL=redis://localhost:6379/0
GOOGLE_CLIENT_ID=...           # Google Cloud Console → OAuth client ID (Web application)
GOOGLE_CLIENT_SECRET=...       # Matching secret
GOOGLE_REDIRECT_URI=http://localhost:8000/api/auth/google/callback
FRONTEND_URL=http://localhost:3000
SESSION_SECRET=...             # Required, 32+ chars: openssl rand -hex 32
GOOGLE_API_KEY=...             # Required for chatbot
GROQ_API_KEY=...               # Enables the Qwen fallback on Groq
SMTP_USERNAME=...              # Gmail address the seat tracker sends from
SMTP_PASSWORD=...              # That account's Google app password
CRON_SECRET=...                # Bearer token for the seat check: openssl rand -hex 32
```

### Seat tracker

Students sign in with Google on the Seats page, the only place that needs it, and watch CRNs there (`/seats`, through `/api/seat-watches`, stored per user in the `seat_watches` table, up to 10 each). `POST /api/seat-watches:check` reads every watched section's seats from Banner's public section lookup by CRN, once per CRN however many students watch it, and emails each student at their Google sign-in address when a section goes from full (zero or fewer seats) to open. A section that stays open emails once; one that fills and reopens emails again. A failed email is retried on the next run.

The check needs `Authorization: Bearer $CRON_SECRET` and is left out of the OpenAPI schema, since a scheduler calls it, not the website. [cron-job.org](https://cron-job.org) runs it every minute: create a job for `https://<domain>/api/seat-watches:check` with the POST method, an every-minute schedule and, under Advanced → Headers, `Authorization: Bearer <CRON_SECRET>`. (Vercel Cron would work too, but per-minute crons need a Pro plan.) Overlapping runs are skipped through a 55-second Redis lock and answer `409`.

Emails go out through Gmail's SMTP server (`smtp.gmail.com:465`) from `SMTP_USERNAME`, a Gmail account kept for BetterSSB, signed in with an [app password](https://myaccount.google.com/apppasswords). App passwords need 2-Step Verification on that account and are revoked when its password changes. Gmail stops an account from sending for up to a day after about 500 emails in a day. Without these settings, development logs each email and production turns the check off (`503`).

The API won't start without `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and a valid `SESSION_SECRET`.

The advisor uses PydanticAI with Gemini 3.8 Flash and, when `GROQ_API_KEY` is set, Qwen3.8 27B on Groq. New chats start with Gemini and low thinking effort; the composer’s “Think deeper” toggle enables high effort on either provider. Each saved chat retains its effort and the provider that last completed a reply. Model-not-found, rate-limit and server errors before the model’s first stream event trigger a fallback to the other provider, including a return from Groq to Gemini. Failures after streaming starts end the reply without combining answers or changing the saved provider.

### Authentication

Sign-in is Google only, using the OAuth 2.0 authorization code flow with OpenID Connect, via [Authlib](https://docs.authlib.org/).

1. `GET /api/auth/google?next=/search` redirects to Google with `state`, `nonce`, and a PKCE challenge. `next` is the page to come back to, a path on the frontend; anything else is ignored. Those values are kept in Redis. A signed cookie that expires after 10 minutes ties them to the browser that started the flow, so sign-in must finish within that time.
2. `GET /api/auth/google/callback` checks `state`, exchanges the code, and validates the ID token locally against Google's keys (signature, `iss`, `aud`, `exp`, `nonce`). It then upserts the user by Google's `sub` (never by email), opens a session, and redirects to the `next` page on `FRONTEND_URL` (the home page without one). If sign-in fails, it redirects there too and appends `auth_error=access_denied|failed|account_disabled` to the query.
3. Sessions are server-side, in the Postgres `sessions` table. The `__Host-Http-sid` cookie (`Secure`, `HttpOnly`, `SameSite=Lax`, host-only) holds a random 256-bit token, and only its SHA-256 hash is stored. Sessions expire after 7 days of inactivity or 30 days total. Each sign-in issues a new ID.
4. `DELETE /api/auth/session` deletes the session row and clears the cookie, and answers `204` even without one. `GET /api/users/me` returns the current user, or `401`.

Only identity scopes (`openid email profile`) are requested. Google's access token is discarded after sign-in, and no refresh token is requested or stored.

Cookies are always `Secure`. In development, use Chrome on `http://localhost`, which Chrome treats as secure.

The API has no CORS. The web app calls it same-origin at `/api`: Next.js rewrites `/api/*` to `API_ORIGIN` (`apps/web/next.config.ts`). In production, serve both from one domain and route `/api` to the backend at your reverse proxy, so the API sees the client's address in `X-Forwarded-For`; the rewrite doesn't add it. The extension gets the API host in its `host_permissions`, which lets it call the API without CORS.

The website and the extension run as guests today: account sync is a later phase, so neither shows a sign-in button yet. The endpoints above and `apps/web/src/lib/auth.ts` stay in place for it. When sign-in is added, both clients will go through the backend and never talk to Google or hold a token: the website links to `/api/auth/google` and reads `/api/users/me`; the extension's requests use `credentials: "include"`, and its host permission for the API lets the same session cookie through.

The extension reads its config at build time. Copy `apps/extension/.env.example` to `apps/extension/.env` (or `.env.production` for release builds):

```env
WXT_API_ORIGIN=http://localhost:8000   # Backend API origin; paths start with /api
WXT_WEB_ORIGIN=http://localhost:3000   # The website, opened from the popup
```

The website reads `NEXT_PUBLIC_EXTENSION_INSTALL_URL` the same way, plus `SITE_URL` (its public origin, for canonical links, the sitemap and social cards) and `API_ORIGIN` (where `/api` is proxied). See `apps/web/.env.example`.

## Contributing

1. Fork the repo and create a feature branch.
2. Follow the existing code style — Prettier + ESLint for TS, Ruff for Python.
3. Write tests for new services.
4. Open a PR with a clear description.

## License

MIT
