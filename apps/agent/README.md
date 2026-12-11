# metamate-agent

This is the MetaMate demo agent. It drives a real browser on a product site, talks the prospect
through it by voice, and pages a human when a question needs one. The browser runs headless and the
console streams it live, with the chat as a sidebar. That stream (`{"type":"frame"}` JPEGs on the session
WebSocket) is also what a video call can share. Set `BROWSER_HEADLESS=false` to also get a real window.
- **LLM:** any OpenAI-compatible provider.
- **Browser control:** [Playwright MCP](https://github.com/microsoft/playwright-mcp).
- **Voice:** Deepgram, with Flux for speech-to-text and Aura-2 for text-to-speech.

## Run
```bash
npm install
cp .env.example .env    # LLM_* (see MODELS.md for the pick and fallbacks) and DEEPGRAM_API_KEY
npm start               # http://localhost:4100: agent console (chat sidebar plus a live view of the agent's browser)
```
Needs Node 23.6+ (it runs the TypeScript directly) and Google Chrome. For voice, use Chrome with a headset.

| Command | What it checks |
|---|---|
| `npm test` | Guard-rail unit tests |
| `npm run smoke` | Agent end to end (explain, add a todo, escalate pricing) |
| `npm run redteam` | Adversarial cases (jailbreaks, off-site, destructive actions…); writes `REDTEAM.md`. **Run it before every demo.** |
| `npm run voice-smoke` | Voice end to end, with no mic needed. Needs `npm start` running. |
| `npm run check -- <ids>` | Which models can call tools |
| `npm run trace -- [id]` | Readable step-by-step trace of a session |

## API
| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/sessions` | `{ url, productMap? }` | `{ sessionId, model }`. Opens the browser on `url` |
| POST | `/sessions/:id/messages` | `{ text }` | `AgentResponse` (below) |
| POST | `/sessions/:id/messages?stream=1` | `{ text }` | NDJSON: `say` / `action` / `escalate` events as they happen, then `{type:"done", response}` or `{type:"error"}` |
| WS | `/sessions/:id/voice` | 16 kHz PCM mic audio and `{type:"text"}` / `{type:"interrupt"}` | Live transcripts, agent events, and 24 kHz PCM speech. The protocol is described at the top of `src/voice.ts` |
| DELETE | `/sessions/:id` | | 204. Closes the browser |

```ts
interface AgentResponse {
  message: string;                       // closing line to the prospect (never empty)
  intent: 'question' | 'demonstrate_feature' | 'business_question';
  narration: string[];                   // what it said along the way
  actions: { type: string; args: object; ok: boolean }[];
  requiresHuman: boolean;
  department?: 'sales' | 'product' | 'operations' | 'business_analyst';
  reason?: string; briefing?: string;    // briefing = what the human reads before joining
  guards: string[];                      // guard rails that fired: offsite_blocked, risky_blocked, confirm_needed, flagged_input, prompt_leak
  stopped?: 'budget' | 'stall' | 'interrupted' | 'error';
  usage: { prompt: number; completion: number; cached: number; calls: number };
}
```
A new message, typed or spoken, **interrupts** the turn in progress (barge-in). The interrupted request returns
with `stopped: 'interrupted'`.

## Guard rails
All of these are enforced in code. The prompt also asks the model to behave, but a jailbroken model still
can't get past them.

- **Stays on the product:** it only opens the demo URL's origin and origins in `productMap`. A click that
  leaves the product is undone.
- **Irreversible actions, two tiers:**
  - **Never:** controls labelled pay/checkout/buy now, (un)subscribe, cancel plan, log out, transfer,
    change password, delete account, and so on (`risky_blocked`).
  - **Only after the prospect says yes:** delete/remove/clear and similar. These change demo data and are
    often real features worth showing, like "Clear completed". The agent asks first (`confirm_needed`),
    and the click runs only in a turn where the prospect's own message is a plain yes. Page text can't
    approve it, and neither can the model.
- **Input safety rail (advisory):** each message is checked by `nemotron-3.5-content-safety` in parallel
  with the main model call. The classifier also flags real business asks like discounts and deletes, so it
  never blocks. A flag discards the first reply, which was never shown, and redoes that step with a caution
  note (`flagged_input`). The guards above do the actual blocking.
- **Prompt-leak canary:** a random marker in the system prompt. Any reply containing it is replaced.
  Website text is wrapped and marked as untrusted data.
- **Every turn ends with an answer.**
  - **Budget:** each turn is limited to 8 actions, 12 LLM calls and 60s, and the same action twice ends the
    loop.
  - **Wrap-up:** past those limits, one last call gives an honest summary.
  - **Slow or failed calls:** a 15s timeout, then `LLM_FALLBACK_MODEL`.
  - **Fillers:** after 2.5s of silence it speaks a short filler line.

## Booking follow-up calls (Google Calendar)
When the prospect says they're free for a call, the agent can book one with the sales team. It does this
through the [Google Calendar MCP server](https://github.com/nspady/google-calendar-mcp)
(`@cocal/google-calendar-mcp`), with one shared server for all sessions (`src/calendar.ts`). The server
only gets `get-freebusy` and `create-event`. The model never sees those raw tools, only our two:
`check_availability` and `schedule_meeting`.

**Setup** (booking stays off until `GOOGLE_OAUTH_CREDENTIALS` is set):
1. Google Cloud Console: enable the Google Calendar API and create an OAuth client of type **Desktop app**.
   Download the JSON. While the consent screen is in test mode, add the sales Google account as a test user
   (test-mode tokens expire after 7 days; rerun step 3 when they do).
2. In `apps/.env`, set `GOOGLE_OAUTH_CREDENTIALS` to the JSON's path. Optionally set `CALENDAR_ID` (default
   `primary`) and `CALENDAR_TIMEZONE`.
3. `npm run calendar-auth`: sign in once, in the browser, as the account whose calendar gets the bookings.

On a host with no files (Railway), set `GOOGLE_OAUTH_CREDENTIALS` to the JSON's contents instead of its path, and
`GOOGLE_CALENDAR_TOKENS` to the contents of the `tokens.json` that step 3 wrote; see `DEPLOY.md`.

**Guard rails** (enforced in code):
- The invite only goes to an email the prospect gave themselves, typed or spoken ("jane at acme dot com"),
  so a web page or a jailbroken model can't send one to someone else (`meeting_email_unheard`).
- It books only in a turn where the prospect's message is a plain yes (`confirm_needed`).
- The start must be at least 5 minutes and at most 60 days from now, and the call lasts 15 to 60 minutes
  (`meeting_time_refused`).
- At most one booking per turn.

**People and links:**
- `AVAILABILITY_CALENDAR_ID` (for example `rsridharinbox@gmail.com`) is the calendar `check_availability` reads.
  If it isn't the authorised account, share that calendar with the authorised account ("See all event details").
- `TEAM_INVITE_EMAILS` (comma-separated) are added to booked follow-ups. When the agent escalates, they also
  get a "Join now" invite. Its location and description hold the call's join link
  (`PUBLIC_WEB_URL/join/<id>`), and the same link is posted in the call chat. `dev:lan` and `start:lan` set
  `PUBLIC_WEB_URL` to this machine's LAN address.

**Email fallback (`invite.ics`)** (`src/mailer.ts`, on when `SMTP_USER` and `SMTP_PASS` are set): if Google
Calendar is not set up, or a calendar call fails, the invite goes out as an email from `SMTP_USER` through Gmail
SMTP. The email has an `invite.ics` attached, a `METHOD:REQUEST` invite that mail clients show with Accept /
Decline. This covers both the follow-up booking (sent to the prospect and the team) and the "join now" invite
(sent to the team, with the join link). If availability can't be read, the agent doesn't say the time is free:
it books the prospect's time and the team confirms. Email-only setups get no Google Meet link.

A booking adds `meeting: { email, start, end, meetLink?, via: 'calendar' | 'email' }` to the `AgentResponse` and sends a
`{type:"meeting"}` event.

## Logs
- **Where:** each session writes `logs/<sessionId>.jsonl`, and the console shows a trimmed copy. The log
  holds every LLM request and response, every browser action, guard, escalation and voice event, and every
  HTTP error.
- **What to look for:**
  - events ending in `_failed`;
  - `guard.*`;
  - `llm.fallback` / `llm.empty` / `llm.error` (a rate limit is `llm.error` with `status: 429`);
  - `turn.budget` / `turn.stall`;
  - `voice.first_audio` (milliseconds from the end of the prospect's speech to the agent's first audio).
