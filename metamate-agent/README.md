# metamate-agent

This is the MetaMate demo agent. It drives a real (headed) browser on a product site, narrates what it does,
and pages a human when a question needs one. It works with any OpenAI-compatible LLM provider. Browser
control comes from [Playwright MCP](https://github.com/microsoft/playwright-mcp).

## Run
```bash
npm install
cp .env.example .env    # set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL (see MODELS.md for the pick and fallbacks)
npm start               # http://localhost:4000: agent console (chat + live browser window)
```
Needs Node 23.6+ (it runs the TypeScript directly) and Google Chrome.

- `npm run smoke`: end-to-end check (explain, add a todo, escalate pricing). Prints `SMOKE PASS`.
- `npm run check -- <model ids>`: probe which models can call tools. With no ids it lists the models.
- `npm run trace -- [session-id]`: readable step-by-step trace of a session (defaults to the newest).

## API
| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/sessions` | `{ url, productMap? }` | `{ sessionId, model }`. Opens the browser on `url` |
| POST | `/sessions/:id/messages` | `{ text }` | `AgentResponse` (below) |
| POST | `/sessions/:id/messages?stream=1` | `{ text }` | NDJSON: `say` / `action` / `escalate` events as they happen, then `{type:"done", response}` or `{type:"error"}` |
| DELETE | `/sessions/:id` | | 204. Closes the browser |

```ts
interface AgentResponse {
  message: string;                       // closing line to the prospect
  intent: 'question' | 'demonstrate_feature' | 'business_question';
  narration: string[];                   // what it said along the way
  actions: { type: string; args: object; ok: boolean }[];
  requiresHuman: boolean;
  department?: 'sales' | 'product' | 'operations' | 'business_analyst';
  reason?: string; briefing?: string;    // briefing = what the human reads before joining
  usage: { prompt: number; completion: number; cached: number; calls: number };
}
```
A second message sent while the agent is still acting gets 409.

## Logs
- **Where:** each session writes `logs/<sessionId>.jsonl`, and the console shows a trimmed copy. The log
  holds every LLM request (full messages and tool definitions, enough to replay it), every response (finish
  reason, token usage, latency, raw body), every browser action and its result, escalations, and HTTP errors.
- **What to look for:** events ending in `_failed`, and `llm.empty` / `llm.error`. A rate limit shows up as
  `llm.error` with `status: 429`.
