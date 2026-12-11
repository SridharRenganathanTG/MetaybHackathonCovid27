# Deploying MetaMate (Railway + Vercel)

- **Agent** (`apps/agent`) runs on **Railway**. It needs a real Chrome and long-lived WebSockets, which serverless platforms can't provide.
- **Web** (`apps/web`) runs on **Vercel**.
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
2. Leave **Root Directory** empty (the repo root). Railway reads `railway.json` at the repo root on its own; no dashboard setting is needed. The build log must say it is using the **Dockerfile**. If it says Railpack or Nixpacks, Railway is running the root `npm start` instead, which starts the web app and crashes the agent. That file sets:
   - the build: `apps/agent/Dockerfile`, with the repo root as context;
   - the health check: `/health`;
   - redeploys only when `apps/agent/**` changes.
3. Under **Settings → Networking**, click **Generate Domain** and enter **4100** as the target port. You get `https://<agent>.up.railway.app`.
4. Set these **Variables**:

   | Variable | Value |
   |---|---|
   | `PORT` | `4100`, the same as the domain's target port |
   | `DEMO_PASSCODE` | the shared passcode |
   | `WEB_URL` | `https://<web>.vercel.app` (from step 2). Join links sent to experts use it too |
   | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_FALLBACK_MODEL` | as in `apps/.env` |
   | `DEEPGRAM_API_KEY`, `TTS_VOICE` | as in `apps/.env` |
   | `LLM_TIMEOUT_MS`, `MAX_SNAPSHOT_CHARS` | optional, as in `apps/.env` |
   | `AGENT_ALLOW_ANY_SITE` | optional, `0` keeps the agent on the demo's own site |
   | `TEAM_INVITE_EMAILS`, `SMTP_USER`, `BREVO_API_KEY` | optional: the agent emails experts the join link when it brings them in. Railway blocks SMTP below the Pro plan, so use a Brevo API key, not `SMTP_PASS`. `SMTP_USER` must be a verified sender in Brevo |

   Don't set:
   - `AGENT_PORT`, because `PORT` above already sets the port;
   - `BROWSER_HEADLESS`, because there's no screen in the container;
   - the Google Calendar variables, because they need a local credentials file, so booking stays off.

## 2. Vercel (web)
1. Create a project with **Add New → Project**, import this repo, and set **Root Directory** to `apps/web`. Check that **Framework Preset** is **Next.js**. If the root directory is wrong, Vercel builds nothing and every page shows Vercel's own `404 NOT_FOUND`.
2. Set these **Environment Variables** for Production:

   | Variable | Value |
   |---|---|
   | `DEMO_PASSCODE` | the same passcode |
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

## 5. API (Railway, second service)
The API (`apps/api`: clients, bookings, conversations, admin) runs as a second Railway service in the same project.

1. **New → GitHub Repo**, pick this repo again. Leave Root Directory as the repo root.
2. **Settings → Config file path**: `/apps/api/railway.json`. It builds with Railpack, starts `npm run start --workspace=apps/api`, and health-checks `/api/v1/health`.
3. **Settings → Networking → Generate Domain** on the port the app logs (it reads Railway's `PORT`).
4. **Variables:**

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | the Postgres connection string |
   | `JWT_SECRET` | a long random string. **Must** be set: the built-in default is public |
   | `ADMIN_BOOTSTRAP_PASSWORD` | password for the first `admin` account (default `admin`) |
   | `FRONTEND_URL` | `https://metayb-hackathon-covid27.vercel.app` (comma-separated list allowed) |
   | `NODE_ENV` | `production` |

5. Create the tables once, from your machine, against the production database:
   `DATABASE_URL=<prod url> npm run db:push --workspace=apps/api`
6. On Vercel set `API_URL=https://<api>.up.railway.app` and redeploy.
7. Check: `https://<api>.up.railway.app/api/v1/health` returns `{"success":true,...}`.

**Admin login.** The first login on an empty `admin_users` table creates `admin` with `ADMIN_BOOTSTRAP_PASSWORD` (or `admin` when unset). There's no change-password screen yet. To change a password, or add an admin, run this against the production database:
`DATABASE_URL=<prod url> npm run admin:set-password --workspace=apps/api -- admin '<new password>'`

## Limits
- **One agent replica.** Sessions live in memory, so don't scale Railway past 1.
- **Railway trial:** $5 of credit for 30 days and a 1 GB memory cap. Each call runs its own browser (Chrome's headless shell): about 400 MB for the whole agent during a call, so two calls fit at a time. The Hobby plan removes the cap.
- **Briefs** (the handoff notes between prospect and expert) live in the agent's memory and are lost on redeploy.
