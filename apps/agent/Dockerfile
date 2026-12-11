# MetaMate agent: Node 26 plus Google Chrome, which Playwright MCP drives (one browser per live call).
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

# Google Chrome and the system libraries it needs (the agent's browser is the "chrome" channel).
RUN npx playwright install --with-deps chrome

COPY --chown=node:node apps/agent apps/agent
WORKDIR /app/apps/agent
ENV NODE_ENV=production
# Run as the image's unprivileged "node" user, so Chrome keeps its sandbox (it won't start sandboxed as root).
# apps/agent is owned by node so the agent can write logs/ there (an earlier COPY created the folder as root).
RUN chown node:node /app/apps/agent
USER node
# Hosts like Railway set PORT. Don't set AGENT_PORT there: it wins over PORT.
EXPOSE 4100
CMD ["node", "src/server.ts"]
