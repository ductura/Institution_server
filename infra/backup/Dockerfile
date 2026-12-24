# The scheduled backup (POGON-BACKUP-RASPORED): `docker build -f
# infra/backup/Dockerfile .` from the repository root. Its own Render cron job
# (render.yaml, render.staging.yaml; docs/pogon/backup.md), never a route or a
# process of the server. One run is `pnpm backup:create` without pnpm: node runs
# the TypeScript sources directly (type stripping) and the run must send the set
# offsite, because the disk of a cron job is gone after the run
# (--require-offsite; without the DUCTURA_BACKUP_S3_* settings it exits 2).
#
# Not bundled: the command imports scripts/db and server/backup through their
# index.ts, and a bundle would share one import.meta.url between the modules,
# so the entry guards of other commands in those folders would run as well
# (infra/backup/dockerfile.test.ts runs the CMD and expects one line). The
# image therefore holds the installed dependencies, server/ and scripts/; the
# install is the one of infra/web/Dockerfile and keeps the dev dependencies
# (dbmate, which scripts/db imports, is one).
# The image holds no value of the configuration and no secret
# (Dockerfile.dockerignore): database logins, age recipients and the offsite
# keys come only from the environment at run time.
#
# pg_dump and age come from the Debian trixie index of the base image. The
# client's major must be the major of the managed databases
# (postgresMajorVersion "17" in render.yaml), else pg_dump refuses a newer
# server; the build fails here when it is not. Base: the digest-preserving GHCR
# copy of the node image (base-images.yml), the same tag and digest as
# infra/web/Dockerfile, in both stages; change it only by its digest.
FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS install
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/forbidden-terms/package.json packages/forbidden-terms/
COPY packages/test-fakes/package.json packages/test-fakes/
# --ignore-scripts: `prepare` installs git hooks, which a run has no use for.
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM ghcr.io/ductura/ci-base-node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-17 age \
  && /usr/lib/postgresql/17/bin/pg_dump --version | grep -Eq '^pg_dump \(PostgreSQL\) 17\.' \
  && age --version \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=install /src/node_modules node_modules
COPY package.json package.json
COPY server server
COPY scripts scripts
# The local set lives only for the run, in a folder the unprivileged user owns.
RUN mkdir -p /tmp/ductura-backup && chown node:node /tmp/ductura-backup
# The major-17 tools themselves, not Debian's wrapper that picks a client by
# the server it finds (DUCTURA_PG_BIN_DIR, scripts/operations/backup/backup.ts).
ENV DUCTURA_BACKUP_DIR=/tmp/ductura-backup DUCTURA_PG_BIN_DIR=/usr/lib/postgresql/17/bin
USER node
CMD ["node", "scripts/operations/backup/backup.ts", "--require-offsite"]
