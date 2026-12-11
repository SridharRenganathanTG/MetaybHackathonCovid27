# MetaMate agent: Node 26 plus Chrome's headless shell, which Playwright MCP drives (one browser per live call).
# Build from the repo root, where the lockfile is:   docker build -f apps/agent/Dockerfile .
FROM node:26-bookworm
WORKDIR /app

# Dependencies first, so a code change doesn't reinstall them. The root lockfile covers every workspace;
# npm needs each workspace's package.json to read it, but only installs the agent's.
COPY package.json package-lock.json ./
COPY apps/agent/package.json apps/agent/
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace=apps/agent --no-audit --no-fund

# Chrome's headless shell (about half the memory of full Chrome) and its system libraries. MCP's own installer,
# so the build matches the Playwright version MCP runs.
RUN node node_modules/@playwright/mcp/cli.js install-browser --with-deps chromium-headless-shell
ENV BROWSER_CHANNEL=chromium-headless-shell

COPY apps/agent apps/agent
WORKDIR /app/apps/agent
ENV NODE_ENV=production
# Hosts like Railway set PORT. Don't set AGENT_PORT there: it wins over PORT.
EXPOSE 4100
CMD ["node", "src/server.ts"]
