# MetaMate discovery service: explores a product in headless Chromium, builds its capability graph, keeps
# demo accounts in memory, and runs the egress proxy the agent's browser goes through. It needs a real browser,
# long-lived processes and in-memory state, so it runs on a container host (Railway), not on Vercel.
# Build from the repo root, where the lockfile is:   docker build -f apps/api/Dockerfile .
FROM node:26-bookworm
WORKDIR /app

# Dependencies first, so a code change doesn't reinstall them. npm needs each workspace's package.json to read
# the root lockfile, but only installs this one (dev dependencies included: the build needs TypeScript).
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/agent/package.json apps/agent/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=apps/api --include=dev --no-audit --no-fund

# Chromium's headless shell and its system libraries, matching this Playwright version, in a path the
# unprivileged user below can read.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx --workspace=apps/api playwright install --with-deps --only-shell chromium

COPY apps/api apps/api
RUN npm run build --workspace=apps/api

# Run as the image's unprivileged user, never root.
USER node
WORKDIR /app/apps/api
ENV NODE_ENV=production
# Hosts like Railway set PORT for the HTTP API. The agent egress proxy uses AGENT_EGRESS_PROXY_PORT.
EXPOSE 4000 4010
CMD ["node", "dist/server.js"]
