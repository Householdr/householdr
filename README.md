# Householdr

A web platform that divides household tasks fairly among the members of a household, week by week, and
tracks whether they get done. Fully accessible and responsive-first.

- Each task's weight is personal: how long it takes and how effortful and draining it is **for each
  member**, learned from a quick "which is harder?" comparison game rather than rating forms.
- Tasks recur on simple frequencies (daily … yearly) or on complex calendars such as waste collection.
- A weekly plan assigns every occurrence; members bound to some tasks are compensated with less of the
  rest; children and members with reduced capacity carry a smaller share.
- A running balance keeps things fair over time. Missing a task is never punished; it only means
  catching up.

This repository is the **core**: every feature of the free tier, the same code we run for our hosted
service, and everything you need to host it yourself
([ADR-0021](docs/adr/0021-self-hosted-edition.md)).

## Status

**Before the first release.** The product is designed in
[architecture decision records](docs/adr/README.md); ADRs move from `Draft` to `Accepted` once
reviewed, and only accepted ADRs are built
([ADR-0022](docs/adr/0022-development-standards-and-adr-first.md)). Most of what a household would see
is built: signing up, households and invitations, tasks and how heavy each is for whom, the weekly
plan, balances, absences and notifications. A feature sits behind a release flag until it is released
([ADR-0015](docs/adr/0015-feature-flags-and-experiments.md)), and some flags are still off, those of
signing up and signing in among them. So a release installs and runs, as
[self-hosting](#self-hosting) describes, but offers no sign-up yet: a feature reaches a release once
its flag is removed or defaults to on.

| Package | Holds |
|---|---|
| `packages/domain` | The business rules, as pure functions |
| `packages/db` | Schema, migrations and queries |
| `packages/application` | Use cases: authorise, validate, run the transaction, emit events |
| `packages/adapters` | The outside world: the guarded outbound client, and the implementations of the use cases' ports |
| `packages/auth` | Sign-in, sessions and cookies, over the account tables |
| `apps/web` | The SvelteKit app: pages, and routes that call use cases |
| `apps/worker` | Background jobs that call use cases |

How they may depend on each other is in [ADR-0023](docs/adr/0023-application-layer.md) §2, and ESLint
enforces it.

## Documentation

- [Architecture decision records](docs/adr/README.md): what the product does and why.
- [Development standards](docs/standards/README.md): how code is written, as numbered rules
  (`PROC-*`, `PRIN-*`, `CODE-*`, `UI-*`, `TEST-*`, `SEC-*`).
- [Self-hosting Householdr](docs/self-hosting.md): running an instance of your own.
- [Your tasks in your own tools](docs/api.md): the API, for a screen, a script or an assistant.
- [Releasing Householdr](docs/releasing.md): how a release happens, and what to do when one fails.
- [AGENTS.md](AGENTS.md): the entry point for AI coding agents.

## Self-hosting

A self-hosted instance runs `web`, `worker`, `migrate` and `postgres` from the published container
images with [`compose.yaml`](compose.yaml), behind a reverse proxy for TLS of your choice. You provide
a server, a domain, SMTP credentials and VAPID keys for push; every setting is an environment
variable, listed in [`.env.example`](.env.example). [Self-hosting Householdr](docs/self-hosting.md)
says how to set one up, upgrade it and back it up. Nothing is ever sent back to us: no telemetry, no update checks, no
licence server. See [ADR-0021](docs/adr/0021-self-hosted-edition.md) §5.

Whoever runs an instance is the controller of the data in it.

## Licence

Householdr is **source-available, not open source**. It is published under the
[Functional Source License, version 1.1, with Apache 2.0 as the future licence](LICENSE)
(FSL-1.1-ALv2):

- You may read, run, modify and self-host it, for your own household, family or friends, or inside an
  organisation, and share your changes.
- You may not use it to offer a competing commercial product or service, such as a paid hosted chores
  service.
- Each release becomes available under Apache 2.0 two years after it is published.

The name "Householdr" and its logo are not covered by the licence. The list of the most used passwords
([`common-passwords.ts`](packages/auth/src/common-passwords.ts)) comes from
[SecLists](https://github.com/danielmiessler/SecLists), under the MIT licence.

## Contributing

You need Node.js 26 and pnpm (`corepack enable` picks up the version the repository pins). Then
`pnpm install`, and `pnpm verify` runs the same lint, format, type and unit checks as CI.

The database tests need a PostgreSQL server, on which each test file creates and drops its own
database. Point `TEST_DATABASE_URL` at a superuser there, for example in a throwaway container
reachable only from your machine. The tests themselves run as the two roles of production, neither a
superuser: the owner, which migrates, and the app's, which row-level security binds:

```sh
docker run --rm -d -p 127.0.0.1:5432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18 -c fsync=off
export TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres
```

`fsync=off` spares each drop a wait for every file the other tests' databases wrote to reach the
disk: use it only on a throwaway test server, whose data needn't survive a crash.

After changing `packages/db/src/schema.ts`, generate the migration with
`pnpm --filter @householdr/db generate --name <what-changed>`, and review the SQL it writes. A new
household-owned table gets row-level security and its policy in the same migration (CODE-17).
Migrations run as the tables' owner, which row-level security doesn't bind, so a data migration
reaches every household; the app's role is bound always (ADR-0008 §9, clarification).

End-to-end tests run against a test build of the web app and the built worker:
`pnpm --filter @householdr/web build:test` and `pnpm --filter @householdr/worker build`, then
`pnpm test:e2e` (the first time, `pnpm --filter @householdr/web exec playwright install chromium`).
They also need `TEST_DATABASE_URL`: each run starts both on a database of its own, where every test
adds the accounts it signs in to, and drops it at the end. The worker sends its e-mails to
[Mailpit](https://mailpit.axllent.org) on its default ports (SMTP on 1025, the web interface and API
on 8025), where the tests read them: run it with
`docker run -p 1025:1025 -p 8025:8025 axllent/mailpit:v1.31.4`, the version CI uses, or its binary. The dev server
(`pnpm --filter @householdr/web dev`) and the test build also have a pseudo-locale: with the cookie
`PARAGLIDE_LOCALE=en-XA`, all text from the message catalogue shows accented, longer and in
brackets, so a hard-coded string or a layout too tight for longer languages stands out
(ADR-0016 §5).

On WSL2, the wall clock can step back by up to a few seconds, about every 30 seconds
(`systemd-journald` logs "Time jumped backwards"). An end-to-end test, which runs on the real clock,
can then fail locally and pass in CI. Run the file again before looking for the cause in your change.

Every feature starts with an accepted ADR (PROC-1); bug fixes, refactors, tests and copy fixes don't
need one. Pull requests follow the [template](.github/pull_request_template.md) and the
[process standard](docs/standards/process.md).

Never commit secrets: all configuration comes from environment variables, and `.env` files are ignored
(SEC-1). Before your first commit, install the secret scan that also runs in CI:

```sh
pipx install pre-commit   # or: brew install pre-commit
pre-commit install
```

Contribution guidelines and the Contributor License Agreement follow with the first code
([ADR-0021](docs/adr/0021-self-hosted-edition.md) §3).

## Security

Please report vulnerabilities privately through GitHub's private vulnerability reporting on this
repository, not in public issues ([ADR-0017](docs/adr/0017-security-baseline.md) §11).
