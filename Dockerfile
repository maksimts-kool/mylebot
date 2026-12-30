# Layers go from what changes least to what changes most, so a normal update
# only recompiles the source and replaces the last few small layers.
FROM node:24-bookworm-slim AS base
WORKDIR /app
# npm otherwise asks the registry for a newer npm in the middle of a build.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

# Every release raises the version in both manifests. Blanking it here keeps
# the npm layers below cached until the dependencies themselves change.
FROM base AS manifests
COPY package.json package-lock.json ./
RUN node -e 'const fs = require("node:fs"); for (const file of ["package.json", "package-lock.json"]) { const json = JSON.parse(fs.readFileSync(file, "utf8")); json.version = "0.0.0"; if (json.packages) json.packages[""].version = "0.0.0"; fs.writeFileSync(file, JSON.stringify(json)); }'

FROM base AS build
COPY --from=manifests /app/package.json /app/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm --mount=type=cache,target=/root/.cache/prisma \
  npm ci --prefer-offline --no-audit --no-fund
COPY prisma.config.ts ./
COPY prisma/schema.prisma ./prisma/
RUN node node_modules/prisma/build/index.js generate
COPY tsconfig.json vitest.config.ts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=manifests /app/package.json /app/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm --mount=type=cache,target=/root/.cache/prisma \
  npm ci --omit=dev --prefer-offline --no-audit --no-fund
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
# Fonts for the /profile card; the slim image has none of its own.
COPY assets ./assets
COPY prisma.config.ts ./
COPY --chmod=755 scripts/docker-entrypoint.sh ./
COPY prisma ./prisma
# The real manifests, with the version the npm layers were built without.
COPY package.json package-lock.json ./
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
CMD ["./docker-entrypoint.sh"]
