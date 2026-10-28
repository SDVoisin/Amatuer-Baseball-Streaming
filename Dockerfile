# One image for the API (which also serves the web app) and the video worker.
#   docker build -t diamond .
#   docker run diamond                      # API + web on :4000
#   docker run diamond pnpm --filter @diamond/api worker   # video worker

FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @diamond/web build

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable
WORKDIR /app
COPY --from=build /app /app
ENV NODE_ENV=production \
    WEB_DIST=/app/apps/web/dist \
    STORAGE_DIR=/data \
    API_PORT=4000
VOLUME /data
EXPOSE 4000
CMD ["sh", "-c", "pnpm --filter @diamond/api db:migrate && pnpm --filter @diamond/api start"]
