# MetaMate

**Your demo's best teammate.**

MetaMate is an AI-powered product demonstration and human collaboration platform. It learns a web application on its own (discovery, semantic analysis, Product Capability Graph), plans a demonstration from a prospect's requirement, and runs it live on a video call with voice.

## Services

| Service | Folder | Port | What it does |
|---|---|---|---|
| Web | `apps/web` | 3000 | Next.js landing page, call room, LiveKit token route |
| Discovery API | `apps/api` | 4000 | Discovery, exploration, Groq analysis, capability graph, workflow planner |
| Conversation agent | `apps/agent` | 4100 | Voice (Deepgram), LLM tool loop, Playwright browser, LiveKit screen share |

## Getting started

1. Run `npm install` at the repository root.
2. Copy `apps/.env.example` to `apps/.env` (web and agent) and `apps/api/.env.example` to `apps/api/.env` (discovery API), then fill in the keys.
3. Run `npm run dev` to start all three services.

Health check: http://localhost:4000/api/v1/health

## Development guidelines

- Create separate feature branches and submit changes through pull requests.
- Never commit credentials or confidential data (`.env` files are gitignored).
- Disclose AI-generated components and external dependencies.
