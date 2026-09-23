FROM node:22-bookworm-slim AS workspace

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /workspace

RUN corepack enable && corepack prepare pnpm@10.18.3 --activate
COPY . .

FROM workspace AS server-build
RUN --mount=type=cache,id=pnpm-server,target=/pnpm/store \
    pnpm install --frozen-lockfile --config.confirm-modules-purge=false && \
    pnpm --filter @noname/server build && \
    pnpm --dir packages/server prune --prod

FROM node:22-bookworm-slim AS server
ENV NODE_ENV=production
ENV PORT=8082
WORKDIR /app

RUN groupadd --system --gid 10001 noname && \
    useradd --system --uid 10001 --gid noname --home-dir /app noname
COPY --from=server-build --chown=noname:noname /workspace/packages/server/dist ./dist
COPY --from=server-build --chown=noname:noname /workspace/packages/server/node_modules ./node_modules

USER noname
EXPOSE 8082
CMD ["node", "dist/cli.js"]

FROM workspace AS web-build
ARG NONAME_BUILD_CHANNEL=release
ARG NONAME_BUILD_COMMIT=container
ARG NONAME_BUILD_TIME=unknown
ENV NONAME_BUILD_CHANNEL=$NONAME_BUILD_CHANNEL
ENV NONAME_BUILD_COMMIT=$NONAME_BUILD_COMMIT
ENV NONAME_BUILD_TIME=$NONAME_BUILD_TIME
RUN --mount=type=cache,id=pnpm-web,target=/pnpm/store \
    pnpm install --frozen-lockfile --config.confirm-modules-purge=false && \
    pnpm build

FROM caddy:2.10-alpine AS web
COPY --from=web-build /workspace/dist /srv
