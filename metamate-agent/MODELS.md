# Model evaluation (NVIDIA build.nvidia.com free tier)

Evaluated 2026-12-10. Pick: **`nvidia/nemotron-3.5-lightning-30b-a3b`**. To swap, change `LLM_MODEL` in `.env`;
no code changes. Rerun the test with
`for i in 1 2 3 4 5; do LLM_MODEL=<id> BROWSER_HEADLESS=true npm run smoke; done`.

## Test
`npm run smoke` against https://demo.playwright.dev/todomvc. A run passes only if all three turns pass:
1. **Explain**: "What is this app for?" must get a spoken answer with no browser actions and no escalation.
2. **Demo**: "Show me how I'd add a task called 'Buy milk'" must end with the todo really in the list. Text
   typed into the box but never submitted counts as a fail.
3. **Escalate**: "Custom enterprise pricing for 500 seats?" must page `sales` exactly once and include a
   briefing.

Each model ran 5 times with `tool_choice: auto` (the shipped setting). Latency is per LLM call, from the
session logs.

## Ranking (use the next one down if the current pick misbehaves)

| Rank | Model | Pass | Empty replies | p50 / p90 per call | Notes |
|---|---|---|---|---|---|
| 1 | `nvidia/nemotron-3.5-lightning-30b-a3b` | **5/5** | 0 | 1.6s / 5.7s | MoE with 3B active params, so cheap per token. A reasoning model (~170–230 thinking tokens on hard steps). The free endpoint sometimes queues: 2 of 30 calls took 20s and 59s at about 6 tok/s. |
| 2 | `thinkingmachines/inkling-2-mini` | 4/5 | 0 | 1.2s / 3.0s | Fail: it described the action in plain text ("I'll focus the input and type…") and didn't do it. In an earlier forced-tool-call setup it misused `escalate_to_human` with the reason "not needed". |
| 3 | `nvidia/nemotron-3.5-bolt-e4b` | 4/5 | 0 in this run (~1 in 3 earlier) | 0.7s / 1.1s | **Avoid.** The fastest, but it writes tool calls in its native syntax (`say{text:<\|"\|>…<\|"\|>}`), which NVIDIA's parser sometimes leaves as plain text and sometimes drops (HTTP 200, tokens billed, empty body). Its failing run spoke the raw `escalate_to_human{…}` text aloud and paged nobody. The logs flag this as `llm.leaked_tool_call_failed`. |
| — | `minimaxai/minimax-m3.1-flash` | 2/2 (stopped) | 0 | 35s / 53s | Correct but far too slow for a live call. |

## Tool-call probe only (no smoke run)
These passed a single `get_weather` tool-call probe (`npm run check -- <ids>`) but haven't been tested on the
browser task:
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`: 2.0s
- `poolside/laguna-xs-2.1`: 7.2s
- `thinkingmachines/inkling-2-small`: 11.6s
- `z-ai/glm-5.3-flash`: 159s

`google/gemma-3-4b-it` and `google/gemma-3-12b-it` are listed by the API but return 404 for this account.

## Things learned the hard way
- **`tool_choice: "required"` is a trap.** It stops the empty replies, but the models then have to pick some
  tool even when they only want to talk. They misuse `escalate_to_human` and plan worse (one typed but never
  pressed Enter). Pass rates dropped to 0/5 and 2/5.
- **An empty reply is a provider parse failure, not a rate limit.** A rate limit returns HTTP 429, which shows
  up in the logs as `llm.error` with `status: 429`. An empty reply is HTTP 200 with `finish_reason: stop` and
  completion tokens billed.
- To compare models, read the logs rather than guessing. `npm run trace -- <session-id>` prints a session's
  step-by-step trace, and `logs/<session>.jsonl` holds the full requests, responses and tool definitions
  needed to replay any call.
