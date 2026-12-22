# Self-hosting Householdr

You can run your own Householdr for your household, family or friends
([ADR-0021](adr/0021-self-hosted-edition.md) §5). An instance is four containers, started with Docker
Compose from [`compose.yaml`](../compose.yaml):

| Service | Does |
|---|---|
| `postgres` | The database, from the upstream PostgreSQL image |
| `migrate` | Brings the database up to the release you run, then exits |
| `web` | The app people use, on `127.0.0.1:3000` for your reverse proxy |
| `worker` | Background jobs: weekly plans, e-mails and push notifications |

`web`, `worker` and `migrate` are the images we publish for each release, at
`ghcr.io/householdr/householdr-web`, `-worker` and `-migrate`, tagged with the version. Nothing is
ever sent back to us: no telemetry, no update checks, no licence server.

Whoever runs an instance is the **controller** of the data in it. What an instance stores, and for how
long, is in [ADR-0012](adr/0012-privacy-and-data-protection.md) §2 and §5, for your own privacy notice.

## What you need

- A server with Docker Engine and Docker Compose 2.23 or later, for x86-64 (`linux/amd64`).
- A domain name for the instance, pointing at that server.
- An SMTP server to send e-mail from, with its credentials.
- A reverse proxy for TLS. The examples use [Caddy](https://caddyserver.com), which gets and renews
  the certificate itself.

## 1. Get the files

Take `compose.yaml` and `.env.example` from the release you want to run, here `X.Y.Z`. Its release
notes list each version.

```sh
mkdir householdr && cd householdr
curl -fsSLO https://raw.githubusercontent.com/Householdr/householdr/vX.Y.Z/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/Householdr/householdr/vX.Y.Z/.env.example
chmod 600 .env
```

## 2. Fill in `.env`

Every setting is explained in the file itself. With Compose:

- **`HOUSEHOLDR_VERSION`**: the release to run, such as `X.Y.Z`.
- **`POSTGRES_PASSWORD`** and **`APP_DATABASE_PASSWORD`**: two different passwords, one for the role
  that owns the tables and runs the migrations, one for the role the app connects as. Generate each
  with `openssl rand -hex 32`. Compose builds `DATABASE_URL` and `MIGRATION_DATABASE_URL` from them,
  so leave those two lines as they are.
- **`ORIGIN`**: the address people use, such as `https://householdr.example.org`. Passkeys belong to
  its host name, so choose it once.
- **`SESSION_SECRET`**, and **`TOTP_ENCRYPTION_KEYS`** for two-factor authentication: generate each
  key with `openssl rand -base64 32`.
- **`SMTP_HOST`**, **`SMTP_PORT`**, **`SMTP_USER`**, **`SMTP_PASSWORD`** and **`MAIL_FROM`**.
- **`VAPID_PUBLIC_KEY`**, **`VAPID_PRIVATE_KEY`** and **`VAPID_SUBJECT`**, for push notifications: see
  below, or leave all three empty for an instance without push.

Compose refuses to start while a required setting is missing, and names it.

### VAPID keys for push notifications

The web app's image generates a key pair with Node.js's own crypto, so you need nothing else:

```sh
docker run --rm ghcr.io/householdr/householdr-web:X.Y.Z -e "
  const ecdh = require('node:crypto').createECDH('prime256v1');
  ecdh.generateKeys();
  const key = ecdh.getPrivateKey();
  console.log('VAPID_PUBLIC_KEY=' + ecdh.getPublicKey('base64url'));
  console.log('VAPID_PRIVATE_KEY=' + Buffer.concat([Buffer.alloc(32 - key.length), key]).toString('base64url'));
"
```

Put both lines in `.env`, with `VAPID_SUBJECT` set to an address where push services can reach you,
such as `mailto:admin@example.org`. Keep the same keys for as long as the instance runs: new keys
end every device's push subscription.

## 3. Start it

```sh
docker compose up -d
docker compose ps
```

On the first start, `postgres` creates the database and both roles, and `migrate` creates the tables,
then exits. `web` and `worker` start once it succeeded. `docker compose logs migrate` shows why, if
it didn't. Once `web` is up, it answers on this server:

```sh
curl -fsS http://127.0.0.1:3000/health
```

`postgres` creates the roles on its first start only. To change `APP_DATABASE_PASSWORD` later, change
it in the database too, then restart:

```sh
docker compose exec postgres psql --username householdr --dbname householdr \
  --command "alter role householdr_app password 'the-new-password'"
docker compose up -d
```

## 4. Put Caddy in front

`web` only listens on `127.0.0.1:3000`. With Caddy on the same server, this `Caddyfile` serves it on
your domain over HTTPS:

```caddyfile
householdr.example.org {
	reverse_proxy 127.0.0.1:3000
}
```

Caddy passes on the visitor's address in `X-Forwarded-For`, which the app uses to limit failed
sign-ins per address; `ADDRESS_HEADER` and `XFF_DEPTH` in `.env` are already set for one proxy in
front. Another proxy works the same way, as long as it sets that header and terminates TLS.

## Upgrading

Read the release notes of every version between yours and the new one: they say if anything needs
doing by hand. Then back up the database (below), take the new release's `compose.yaml`, set the new
version in `.env` and restart:

```sh
curl -fsSLO https://raw.githubusercontent.com/Householdr/householdr/vX.Y.Z/compose.yaml
docker compose pull
docker compose up -d
```

Compare your `.env` with the new release's `.env.example` too: a new setting is listed there.

`migrate` brings the database up to the new release before the new `web` and `worker` start.
Migrations only move forward, so going back to an older version means restoring the backup made
before the upgrade.

## Backups

The database holds everything. A dump while the instance runs:

```sh
docker compose exec -T postgres pg_dump --username householdr --format custom householdr > householdr.dump
```

Keep dumps somewhere else than the server, and as private as the instance: they contain every
household's data. To restore one, stop the app and the worker first:

```sh
docker compose stop web worker
docker compose exec -T postgres pg_restore --username householdr --dbname householdr --clean --if-exists < householdr.dump
docker compose up -d
```
