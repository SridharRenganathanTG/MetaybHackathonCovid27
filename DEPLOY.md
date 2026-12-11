# Deploying MetaMate (Railway + Vercel)

- **Agent** (`apps/agent`) runs on **Railway**. It needs a real Chrome and long-lived WebSockets, which serverless platforms can't provide.
- **Web** (`apps/web`) runs on **Vercel**, including `/admin`, the database and `/api/v1/*`.
- **Discovery** (`apps/api`) runs on **Railway** as a second service. It prepares a product before its demo: it explores the site in a real browser, signs in with the prospect's demo account, and builds the plan the agent follows. It needs a real browser, long-running processes and in-memory state, so it can't run on Vercel. See step 6.
- **LiveKit Cloud** carries the video calls. Nothing to deploy for it.

```
prospect / expert browser ──https──▶ Vercel (web) ──AGENT_URL──▶ Railway (agent) ──▶ headless Chrome
          │                              ▲                            │
          └──── wss (voice) ─────────────┼────────────────────────────┘
                                         └──── WEB_URL (LiveKit token) ┘
```

The two deploys point at each other. Create both first, then fill in the URLs (step 3).

## Access: the shared passcode
Set the same `DEMO_PASSCODE` on both services. With it set:
- Every web page asks for the passcode once per browser, then stores a 30-day cookie.
- The agent only starts sessions for the web app.
- The agent's debug console is hidden.

`/stockpilot` stays open, because the agent's own browser has to open it.

If `DEMO_PASSCODE` is unset, nothing is gated. That is the local dev default.

## 1. Railway (agent)
1. Create a project with **New Project → Deploy from GitHub repo**, using this repo on the `main` branch.
2. Leave **Root Directory** empty (the repo root). Under **Variables**, set `RAILWAY_DOCKERFILE_PATH=apps/agent/Dockerfile`, and under **Settings → Config-as-code** set `/apps/agent/railway.json`. There is no `railway.json` at the repo root on purpose: Railway applies a root file to every service from this repo, so the discovery service would build the agent. The build log must say `apps/agent/Dockerfile`. If it says Railpack or Nixpacks, the variable is missing. `apps/agent/railway.json` sets:
   - the build: `apps/agent/Dockerfile`, with the repo root as context;
   - the health check: `/health`;
   - redeploys only when `apps/agent/**` changes.
3. Under **Settings → Networking**, click **Generate Domain** and enter **4100** as the target port. You get `https://<agent>.up.railway.app`.
4. Set these **Variables**:

   | Variable | Value |
   |---|---|
   | `PORT` | `4100`, the same as the domain's target port |
   | `DEMO_PASSCODE` | the shared passcode |
   | `AGENT_SERVICE_SECRET` | a long random value, the same on Vercel. Required: with `NODE_ENV=production` (the Dockerfile) the agent refuses to start without it |
   | `WEB_URL` | `https://<web>.vercel.app` (from step 2). Join links sent to experts use it too |
   | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_FALLBACK_MODEL` | as in `apps/.env` |
   | `DEEPGRAM_API_KEY`, `TTS_VOICE` | as in `apps/.env` |
   | `LLM_TIMEOUT_MS`, `MAX_SNAPSHOT_CHARS` | optional, as in `apps/.env` |
   | `AGENT_ALLOW_ANY_SITE` | optional, `0` keeps the agent on the demo's own site |
   | `TEAM_INVITE_EMAILS`, `SMTP_USER`, `BREVO_API_KEY` | optional: the agent emails experts the join link when it brings them in. Railway blocks SMTP below the Pro plan, so use a Brevo API key, not `SMTP_PASS`. `SMTP_USER` must be a verified sender in Brevo |

   | `GOOGLE_OAUTH_CREDENTIALS`, `GOOGLE_CALENDAR_TOKENS`, `CALENDAR_ID`, `CALENDAR_TIMEZONE` | optional: calendar booking, see below |

   Don't set:
   - `AGENT_PORT`, because `PORT` above already sets the port;
   - `BROWSER_HEADLESS`, because there's no screen in the container;
   - `GOOGLE_CALENDAR_MCP_TOKEN_PATH`, because the agent sets it from `GOOGLE_CALENDAR_TOKENS`.

   **Calendar booking.** Railway has no files and can't open a browser, so sign in on your own machine and paste the results in as variables:
   1. Set up the OAuth client and run `npm run calendar-auth --workspace=apps/agent` locally (see `apps/agent/README.md`). First **publish** the app under Google Auth Platform → Audience: a token from an app still in Testing dies after 7 days.
   2. Set `GOOGLE_OAUTH_CREDENTIALS` to the **contents** of the downloaded OAuth client JSON (`{"installed":{"client_id":…}}`), not a path.
   3. Set `GOOGLE_CALENDAR_TOKENS` to the **contents** of the `tokens.json` that `calendar-auth` wrote (its path is in the command's output; usually `~/.config/google-calendar-mcp/tokens.json`).
   4. Optionally set `CALENDAR_ID` (default `primary`) and `CALENDAR_TIMEZONE` (e.g. `Asia/Kolkata`; the container's own zone is UTC).

   The agent writes both to temporary files when it starts. If booking stops working later, rerun `calendar-auth` and paste the new `tokens.json`.

## 2. Vercel (web)
1. Create a project with **Add New → Project**, import this repo, and set **Root Directory** to `apps/web`. Check that **Framework Preset** is **Next.js**. If the root directory is wrong, Vercel builds nothing and every page shows Vercel's own `404 NOT_FOUND`.
2. Set these **Environment Variables** for Production:

   | Variable | Value |
   |---|---|
   | `DEMO_PASSCODE` | the same passcode |
   | `AGENT_SERVICE_SECRET` | the same value as on Railway |
   | `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | as in `apps/.env` |
   | `NEXT_PUBLIC_LIVEKIT_URL` | as in `apps/.env` |
   | `AGENT_URL` | `https://<agent>.up.railway.app` |
   | `NEXT_PUBLIC_AGENT_WS_URL` | `wss://<agent>.up.railway.app` |

3. Deploy. You get `https://<web>.vercel.app`.

`NEXT_PUBLIC_*` values are baked in at build time. After you change one, **redeploy** Vercel; a restart isn't enough.

## 3. Connect them
1. Put the Vercel URL into Railway's `WEB_URL`. Railway redeploys on its own.
2. Make sure Vercel's `AGENT_URL` and `NEXT_PUBLIC_AGENT_WS_URL` hold the Railway domain. If you added them after the first build, redeploy.

## 4. Check it
- `https://<agent>.up.railway.app/health` returns `{"ok":true,"sessions":0}`.
- `https://<web>.vercel.app` redirects to the passcode page, then lets you in.
- Start a demo. Within about 20 seconds you should hear the greeting and see the browser stream in the call.
- From a second device, open the expert invite link, enter the passcode, and join. All three of you should hear each other.
- If the call never starts, check Railway's **Deploy Logs**. `Could not get a LiveKit token` means `WEB_URL` is wrong or the passcodes differ.

## 5. Database and /admin
The web app stores clients, bookings and conversations in Postgres and serves `/admin` and `/api/v1/*` itself. (Product discovery is a separate service: step 6.)

1. Create the tables once, from your machine, against the production database:
   `DATABASE_URL=<prod url> npm run db:push --workspace=apps/web`
2. Optional sample data: `DATABASE_URL=<prod url> npm run db:seed --workspace=apps/web` (remove it with `-- --clear`).
3. Open `https://<web>.vercel.app/admin`.

**Admin login.** The first login on an empty `admin_users` table creates `admin` with `ADMIN_BOOTSTRAP_PASSWORD` (or `admin` when unset). There is no change-password screen yet. To change a password, or add an admin, run this against the production database:
`DATABASE_URL=<prod url> npm run admin:set-password --workspace=apps/web -- admin "<new password>"`

## 6. Discovery (Railway, second service)
Without it, MetaMate still gives free-form demos, but it can't prepare a product, follow a verified plan or sign in to a product behind a login.

1. In the same Railway project, click **New → GitHub Repo**, pick this repo again, and name the service `discovery`. The name is used in the private addresses below.
2. Under **Variables**, set `RAILWAY_DOCKERFILE_PATH=apps/api/Dockerfile`, and under **Settings → Config-as-code** set `/apps/api/railway.json` (it also sets the `/api/v1/health` check). The build log must say `apps/api/Dockerfile`.
3. Under **Settings → Networking**, click **Generate Domain** with target port **4000**. You get `https://<discovery>.up.railway.app`, which the web app calls. Don't give port 4010 a public domain: it's the agent's egress proxy and must stay on the private network.
4. Set these **Variables** on `discovery`:

   | Variable | Value |
   |---|---|
   | `PORT` | `4000` |
   | `DISCOVERY_API_KEYS` | a long random key, at least 24 characters. Required in production |
   | `DISCOVERY_SESSION_AUTHORISATION` | `true`, so a prospect can prepare any public website |
   | `AGENT_EGRESS_PROXY_PORT` | `4010` |
   | `AGENT_EGRESS_PROXY_HOST` | `::`, so the agent can reach the proxy over Railway's private network |
   | `GROQ_API_KEY`, `GROQ_MODEL`, `AI_PROVIDER` | as in `apps/api/.env` |
   | `FRONTEND_URL` | `https://<web>.vercel.app` |
   | `DISCOVERY_CHROMIUM_SANDBOX` | leave unset. Set it to `false` only if the deploy log says Chromium can't start its sandbox; the container already runs as a non-root user |

   Don't set `DISCOVERY_PRIVATE_NETWORK_EXCEPTIONS`: it's refused in production.
5. Add these **Variables** to the **agent** service:

   | Variable | Value |
   |---|---|
   | `DISCOVERY_API_URL` | `http://discovery.railway.internal:4000` (private network) |
   | `DISCOVERY_API_KEY` | the same key as `DISCOVERY_API_KEYS` above |
   | `AGENT_EGRESS_PROXY_URL` | `http://discovery.railway.internal:4010` |
   | `AGENT_SERVICE_SECRET` | a long random value, the same on Vercel |

6. Add these **Environment Variables** on **Vercel**, then redeploy:

   | Variable | Value |
   |---|---|
   | `DISCOVERY_API_URL` | `https://<discovery>.up.railway.app` |
   | `DISCOVERY_API_KEY` | the same key as `DISCOVERY_API_KEYS` |
   | `AGENT_SERVICE_SECRET` | the same value as on the agent |

7. Check it:
   - `https://<discovery>.up.railway.app/api/v1/health` returns `"status":"healthy"`.
   - The discovery deploy log shows `Agent browser egress proxy on …`.
   - Start a demo of a public site. The call shows "Exploring the product" and then a plan. If it says the agent needs `AGENT_EGRESS_PROXY_URL`, step 5 is missing on the agent.

## Limits
- **One agent replica and one discovery replica.** Sessions, prepared products, demo accounts and access grants live in memory, so don't scale either past 1. A redeploy forgets prepared products: prepare again after one.
- **Memory.** Discovery runs its own headless browser while it prepares a product, about 300–400 MB, so give it its own service rather than sharing the agent's 1 GB.
- **Railway trial:** $5 of credit for 30 days and a 1 GB memory cap. Each call runs its own browser (Chrome's headless shell): about 400 MB for the whole agent during a call, so two calls fit at a time. The Hobby plan removes the cap.
- **Briefs** (the handoff notes between prospect and expert) live in the agent's memory and are lost on redeploy.
