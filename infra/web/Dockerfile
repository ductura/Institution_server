# The web process of the server (DAN-893): `docker build -f infra/web/Dockerfile .`
# from the repository root. Three stages: `build` installs every dependency and
# bundles the server, its PDF worker and the worker process (scripts/build); `test-server`
# (S-1H.7, DAN-938-2; `--target test-server`) and the final stage get those
# three files and nothing of node_modules, plus the versioned declaration forms
# (config/faculties/<slug>/declaration, one exact COPY per folder), which the
# statement route reads from the working directory /app at the same relative
# path as locally (server/http/statement/form.ts; without them every save is
# 409 form_outdated, SRV#1055). (dist/worker.js is the entry of the
# worker process, F4-PM2-R01B; no instruction of this file starts it, so the
# web process and its CMD are unchanged; Render runs it as its own service from
# this image with dockerCommand, render.yaml, POGON-RENDER-WORKER). The final stage stays last, so it is
# the default target. Configuration comes only from
# the environment at `docker run` (APP_DATABASE_URL and the rest, see
# server/config); the image holds no value of it and no secret, and the final
# stage no NODE_ENV (unset counts as production). Base from the approved digest-preserving GHCR copy
# (ghcr.io/ductura/ci-base-node, .github/workflows/base-images.yml); change it
# only by its digest, in every stage, with .nvmrc
# (infra/web/dockerfile.test.ts). Change the two runtime stages together.
FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/forbidden-terms/package.json packages/forbidden-terms/
COPY packages/test-fakes/package.json packages/test-fakes/
# --ignore-scripts: `prepare` installs git hooks, which a build has no use for.
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
RUN pnpm build

# The test server (S-1H.7): the same process in the test mode, which the
# startup check refuses unless NODE_ENV is development or test (DAN-938-1).
# A test NODE_ENV also allows the fake provider (D-09), so this image is never
# production and is never published or tagged as one.
FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS test-server
WORKDIR /app
COPY --from=build /src/dist/server.js dist/server.js
COPY --from=build /src/dist/pdf-import-worker.js dist/pdf-import-worker.js
COPY --from=build /src/dist/worker.js dist/worker.js
COPY --from=build /src/config/faculties/demo-fakultet/declaration config/faculties/demo-fakultet/declaration
ENV HOST=0.0.0.0 PORT=4000 NODE_ENV=test DUCTURA_MODE=test
EXPOSE 4000
USER node
# HOST, HEALTHCHECK and CMD as in the final stage, explained there.
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT??4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--disallow-code-generation-from-strings", "dist/server.js"]

FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0
WORKDIR /app
COPY --from=build /src/dist/server.js dist/server.js
COPY --from=build /src/dist/pdf-import-worker.js dist/pdf-import-worker.js
COPY --from=build /src/dist/worker.js dist/worker.js
COPY --from=build /src/config/faculties/demo-fakultet/declaration config/faculties/demo-fakultet/declaration
# Listen on every interface: the default HOST is the loopback
# (server/config/environment.ts), unreachable from outside a container.
ENV HOST=0.0.0.0 PORT=4000
EXPOSE 4000
USER node
# The liveness route of the contract platform.health.get: 200 also when degraded,
# so healthy means the process answers, not that a database is ready. The
# timeout is above the route's own 2.5 s deadline (server/http/health.ts).
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT??4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--disallow-code-generation-from-strings", "dist/server.js"]
