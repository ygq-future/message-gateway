ARG BUN_IMAGE=oven/bun:1.4.4-slim
ARG BUN_DISTROLESS_IMAGE=oven/bun:1.4.4-distroless

FROM ${BUN_IMAGE} AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY scripts/ctl.mjs ./scripts/ctl.mjs
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/ui/package.json ./packages/ui/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/console/package.json ./apps/console/package.json

RUN bun install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps

RUN mkdir -p /app/data \
  && bun run build \
  && bun build \
    --target=bun \
    --minify \
    --outdir=/app/bundle \
    apps/server/src/index.ts \
    apps/server/src/mail/imap/parser.ts \
    apps/server/src/redaction/astrlink-guard/inference.ts

# Minimal production image with no shell, package manager, or dev tools.
FROM ${BUN_DISTROLESS_IMAGE} AS runtime-distroless
WORKDIR /app

ENV NODE_ENV=production \
    MG_DATA_DIR=/app/data \
    MG_CONSOLE_DIST_DIR=/app/out/dist/console \
    WEBHOOK_HUB_PUBLIC_HOST=0.0.0.0 \
    WEBHOOK_HUB_ADMIN_HOST=0.0.0.0 \
    WEBHOOK_HUB_PUBLIC_PORT=3000 \
    WEBHOOK_HUB_ADMIN_PORT=3001

COPY --from=builder /app/bundle ./bundle
COPY --from=builder /app/out/dist/console ./out/dist/console
COPY --from=builder --chown=1000:1000 /app/data ./data

USER 1000:1000

EXPOSE 3000 3001
VOLUME ["/app/data"]

ENTRYPOINT ["/usr/local/bin/bun"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/bun", "-e", "const bp = (process.env.WEBHOOK_HUB_ADMIN_BASE_PATH || '').trim().replace(/^\\/+|\\/+$/g, ''); const p = bp ? '/' + bp : ''; fetch('http://127.0.0.1:' + (process.env.WEBHOOK_HUB_ADMIN_PORT || '3001') + p + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["run", "/app/bundle/index.js"]

# Default slim image (retains /bin/sh for interactive troubleshooting).
FROM ${BUN_IMAGE} AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    MG_DATA_DIR=/app/data \
    MG_CONSOLE_DIST_DIR=/app/out/dist/console \
    WEBHOOK_HUB_PUBLIC_HOST=0.0.0.0 \
    WEBHOOK_HUB_ADMIN_HOST=0.0.0.0 \
    WEBHOOK_HUB_PUBLIC_PORT=3000 \
    WEBHOOK_HUB_ADMIN_PORT=3001

COPY --from=builder /app/bundle ./bundle
COPY --from=builder /app/out/dist/console ./out/dist/console

RUN mkdir -p /app/data && chown -R bun:bun /app/data

USER bun

EXPOSE 3000 3001
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "const bp = (process.env.WEBHOOK_HUB_ADMIN_BASE_PATH || '').trim().replace(/^\\/+|\\/+$/g, ''); const p = bp ? '/' + bp : ''; fetch('http://127.0.0.1:' + (process.env.WEBHOOK_HUB_ADMIN_PORT || '3001') + p + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["bun", "run", "/app/bundle/index.js"]
