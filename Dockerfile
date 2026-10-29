# One image for the API (which also serves the web app) and the video worker.
#   docker build -t diamond .
#   docker run diamond                                        # API + web on :4000
#   docker run diamond pnpm --filter @diamond/api worker      # video worker
#   docker exec <container> pnpm league:setup "League" admin@example.com "Admin name"

FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/field-agent/package.json apps/field-agent/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @diamond/web build

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
# Fetch pnpm now, so starting the container never needs the network for it.
RUN corepack install
ENV NODE_ENV=production \
    WEB_DIST=/app/apps/web/dist \
    STORAGE_DIR=/data \
    API_PORT=4000 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
VOLUME /data
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://localhost:4000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["sh", "-c", "pnpm --filter @diamond/api db:migrate && pnpm --filter @diamond/api start"]
