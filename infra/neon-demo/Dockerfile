FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/test-fakes/package.json packages/test-fakes/
# --ignore-scripts: `prepare` installs git hooks, which a build has no use for.
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
RUN node infra/neon-demo/build.mjs
FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0
WORKDIR /app
COPY --from=build /src/dist/neon-demo/server.js dist/server.js
COPY --from=build /src/dist/neon-demo/pdf-import-worker.js dist/pdf-import-worker.js
COPY --from=build /src/config/faculties/demo-fakultet/declaration config/faculties/demo-fakultet/declaration
ENV HOST=0.0.0.0 PORT=4000
EXPOSE 4000
USER node
CMD ["node", "--disallow-code-generation-from-strings", "dist/server.js"]
