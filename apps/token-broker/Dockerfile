# syntax=docker/dockerfile:1.7

FROM node:22.21.1-bookworm-slim AS builder

WORKDIR /workspace
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*

COPY . .
RUN corepack enable \
    && yarn install --immutable \
    && yarn workspace @ai-crew-suite/token-broker build \
    && gcc -O2 -s -static \
      -o /container-entrypoint \
      apps/token-broker/container-entrypoint.c

FROM builder AS production-dependencies
RUN yarn workspaces focus --production @ai-crew-suite/token-broker

FROM node:22.21.1-bookworm-slim AS runtime

ENV NODE_ENV=production \
    TOKEN_BROKER_CONTAINER=true \
    TOKEN_BROKER_HOST=0.0.0.0 \
    TOKEN_BROKER_PORT=8085

WORKDIR /app

COPY --from=production-dependencies /workspace/node_modules /app/node_modules
COPY --from=builder /workspace/apps/token-broker/package.json /app/apps/token-broker/package.json
COPY --from=builder /workspace/apps/token-broker/dist /app/apps/token-broker/dist
COPY --from=builder /workspace/apps/token-broker/migrations /app/apps/token-broker/migrations
COPY --from=builder /workspace/apps/token-broker/container-healthcheck.mjs /app/apps/token-broker/container-healthcheck.mjs
COPY --from=builder /workspace/packages/token-broker-client/package.json /app/packages/token-broker-client/package.json
COPY --from=builder /workspace/packages/token-broker-client/dist /app/packages/token-broker-client/dist
COPY --from=builder /workspace/packages/workflow-core/package.json /app/packages/workflow-core/package.json
COPY --from=builder /workspace/packages/workflow-core/dist /app/packages/workflow-core/dist
COPY --from=builder /workspace/packages/storage-postgres/package.json /app/packages/storage-postgres/package.json
COPY --from=builder /workspace/packages/storage-postgres/dist /app/packages/storage-postgres/dist
COPY --from=builder /workspace/packages/token-broker-runtime/package.json /app/packages/token-broker-runtime/package.json
COPY --from=builder /workspace/packages/token-broker-runtime/dist /app/packages/token-broker-runtime/dist
COPY --from=builder /workspace/packages/token-broker-providers/package.json /app/packages/token-broker-providers/package.json
COPY --from=builder /workspace/packages/token-broker-providers/dist /app/packages/token-broker-providers/dist
COPY --from=builder /workspace/packages/token-broker-kms-aws/package.json /app/packages/token-broker-kms-aws/package.json
COPY --from=builder /workspace/packages/token-broker-kms-aws/dist /app/packages/token-broker-kms-aws/dist
COPY --from=builder /workspace/packages/token-broker-kms-gcp/package.json /app/packages/token-broker-kms-gcp/package.json
COPY --from=builder /workspace/packages/token-broker-kms-gcp/dist /app/packages/token-broker-kms-gcp/dist
COPY --from=builder /workspace/packages/token-broker-kms-azure/package.json /app/packages/token-broker-kms-azure/package.json
COPY --from=builder /workspace/packages/token-broker-kms-azure/dist /app/packages/token-broker-kms-azure/dist
COPY --from=builder /container-entrypoint /usr/local/bin/container-entrypoint

RUN rm -f \
      /bin/sh /bin/dash /bin/bash \
      /usr/bin/apt /usr/bin/apt-get /usr/bin/apt-cache \
      /usr/bin/dpkg /usr/bin/dpkg-deb /usr/bin/dpkg-query \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack

HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=12 CMD ["/usr/local/bin/node", "/app/apps/token-broker/container-healthcheck.mjs"]

EXPOSE 8085
USER 65532:65532

ENTRYPOINT ["/usr/local/bin/container-entrypoint"]
CMD ["/usr/local/bin/node", "/app/apps/token-broker/dist/start.js"]
