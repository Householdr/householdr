# One image per service, each a target of this file (ADR-0008 §13). They hold only what CI built
# and tested: nothing is built or installed here (ADR-0009 §5). Build them from the root of a
# workspace after `pnpm build`, and for `web` after
# `pnpm --filter @householdr/web deploy --prod --frozen-lockfile dist/web`, which puts its build
# beside its production dependencies. .dockerignore lets in nothing else.

# Node.js on Debian, the same C library as CI's build, with no shell or package manager, running as
# a user without rights (ADR-0017 §8). Pinned by digest; Dependabot keeps it current (ADR-0009 §7).
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661 AS runtime
LABEL org.opencontainers.image.source=https://github.com/Householdr/householdr \
      org.opencontainers.image.licenses=FSL-1.1-ALv2
ENV NODE_ENV=production
# /app and the files copied into it belong to root, so a service can't change its own code. Each
# service switches back to the user without rights, 65532 (distroless's nonroot), once its files
# are in: by number, so Kubernetes can check `runAsNonRoot` (ADR-0008 §13).
USER root
WORKDIR /app

# The SvelteKit server: stateless, any number of replicas behind a reverse proxy.
FROM runtime AS web
COPY dist/web/package.json ./
COPY dist/web/node_modules ./node_modules
COPY dist/web/build ./build
ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
USER 65532
CMD ["build"]

# The background jobs, bundled with everything they use; any number of replicas.
FROM runtime AS worker
COPY apps/worker/package.json ./
COPY apps/worker/build ./build
ENV WORKER_HEALTH_PORT=3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:' + process.env.WORKER_HEALTH_PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
USER 65532
CMD ["build/index.js"]

# The migrations, run to completion before each release's web app and worker start. The bundle
# finds them in ../migrations.
FROM runtime AS migrate
COPY packages/db/package.json ./
COPY packages/db/migrations ./migrations
COPY packages/db/build ./build
USER 65532
CMD ["build/migrate-database.js"]
