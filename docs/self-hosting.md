# Self-hosting Householdr

You can run your own Householdr for your household, family or friends
([ADR-0021](adr/0021-self-hosted-edition.md) §5).

> **Until the first release is published, there are no images to pull.** A self-hosted
> instance runs on the flags' defaults ([ADR-0015](adr/0015-feature-flags-and-experiments.md) §4): a
> new feature stays off until it is released, and the release notes say so.

An instance is four containers, started with Docker Compose from [`compose.yaml`](../compose.yaml):

| Service | Does |
|---|---|
| `postgres` | The database, from the upstream PostgreSQL image |
| `migrate` | Brings the database up to the release you run, then exits |
| `web` | The app people use, on `127.0.0.1:3000` for your reverse proxy |
| `worker` | Background jobs: weekly plans, e-mails and push notifications |

`web`, `worker` and `migrate` are the images we publish for each release, at
`ghcr.io/householdr/householdr-web`, `-worker` and `-migrate`, tagged with the version. Nothing is
ever sent back to us: no telemetry, no update checks, no licence server.

Whoever runs an instance is the **controller** of the data in it. For your own privacy notice, the
cookies that stay on a device are in [ADR-0012](adr/0012-privacy-and-data-protection.md) §1. Opening a
link from the app, or a step of signing in or adding a passkey, sets one more for a short time, 7 days
at most: §1 lists those too. What an instance stores and for how long is in §2 and §5, and who
receives data in §8. An instance connects out to three parties only: your SMTP provider, the browser
push services your members' devices use, and Have I Been Pwned for the breached-password check
(`BREACHED_PASSWORD_CHECK`), which gets the first five characters of a password's hash. Set
`PRIVACY_URL` to your notice's address, and the app links to it. Heads are asked to pass that link on
to people they add, who may have no account, so give your notice a section for them: "If someone added
you".

If you publish an accessibility statement for your instance, set `ACCESSIBILITY_URL` to its address,
and the sign-in page and the account page link to it.

## What you need

- A server with Docker Engine and Docker Compose 2.23.1 or later, for x86-64 (`linux/amd64`).
- A domain name for the instance, pointing at that server.
- An SMTP server to send e-mail from, with its credentials.
- A reverse proxy for TLS. The examples use [Caddy](https://caddyserver.com), which gets and renews
  the certificate itself.

## 1. Get the files

Take `compose.yaml` and `.env.example` from the release you want to run, here `X.Y.Z`. The
[releases page](https://github.com/Householdr/householdr/releases) lists each version.

```sh
mkdir householdr && cd householdr
curl -fsSLO https://raw.githubusercontent.com/Householdr/householdr/vX.Y.Z/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/Householdr/householdr/vX.Y.Z/.env.example
chmod 600 .env
```

## 2. Fill in `.env`

Every setting is explained in the file itself. With Compose, set at least:

- **`HOUSEHOLDR_VERSION`**: the release to run, such as `X.Y.Z`.
- **`POSTGRES_PASSWORD`**, **`MIGRATION_DATABASE_PASSWORD`** and **`APP_DATABASE_PASSWORD`**: three
  different passwords, for PostgreSQL's superuser, for the role that owns the tables and runs the
  migrations, and for the role the app connects as. Generate each with `openssl rand -hex 32`: hex,
  because they go into a URL, where `@`, `/` or `:` would break it. Compose builds `DATABASE_URL`
  and `MIGRATION_DATABASE_URL` from them, so leave those two lines as they are.
- **`ORIGIN`**: the address people use, such as `https://householdr.example.org`. Passkeys belong to
  its host name, so choose it once. With anything after the host, even a slash, `web` and `worker`
  don't start.
- **`SESSION_SECRET`**: generate it with `openssl rand -base64 32`. With fewer than 32 characters,
  `web` and `worker` don't start.
- **`TOTP_ENCRYPTION_KEYS`** and **`TOTP_ENCRYPTION_KEY_CURRENT`**, for two-factor authentication:
  `1:` followed by a key from `openssl rand -base64 32`, and `1`. With a key of fewer than 43
  characters, `web` doesn't start. Leave both empty for an instance without two-factor: it isn't
  offered then, and only heads without a password, who sign in with a passkey, can do what heads do.
  Once someone has two-factor on, keep
  the keys, and a copy of them: see [Backups](#backups). To change one later, see
  [Changing a two-factor key](#changing-a-two-factor-key).
- **`SMTP_HOST`**, **`SMTP_PORT`**, **`SMTP_USER`**, **`SMTP_PASSWORD`** and **`MAIL_FROM`**.
- **`VAPID_PUBLIC_KEY`**, **`VAPID_PRIVATE_KEY`** and **`VAPID_SUBJECT`**, for push notifications: see
  below, or leave all three empty for an instance without push.
- **`ABUSE_CONTACT`**, **`SECURITY_CONTACT`**, and **`TERMS_URL`** with **`TERMS_VERSION`**, all
  optional: where to report misuse or a taken account, where to report a vulnerability, and your own
  terms, which people then accept when they sign up. With only one of the two for the terms, `web`
  doesn't start.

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
such as `mailto:admin@example.org`. Keep the same keys for as long as the instance runs, unless the
private one may have got out: with new keys, push shows as off on every device and nothing arrives
until its holder turns it on there again.

The app asks people to agree before push goes on for a device, and says through which companies messages
go and what the risk is ([ADR-0014](adr/0014-notifications-and-reminders.md) §7). Your privacy notice has
to say the same. Without the keys, push isn't offered.

## 3. Start it

```sh
docker compose up -d
docker compose ps
```

On the first start, `postgres` creates the database and its two roles, neither a superuser, and
`migrate` creates the tables, then exits. `web` and `worker` start once it has succeeded. `docker compose logs migrate` shows why, if
it didn't. Once `web` is up, it answers on this server:

```sh
curl -fsS http://127.0.0.1:3000/health
```

`web` and `worker` wait at most 10 seconds for a connection to the database. After that, a page shows
an error, and the worker tries again by itself.

### Changing a database password

`postgres` sets the three passwords on its first start only. To change one later, change it in the
database, where `psql` asks for the new one, then in `.env`, and restart:

```sh
docker compose exec postgres psql --username postgres --command '\password householdr_app'
docker compose up -d
```

Use `householdr_app` for `APP_DATABASE_PASSWORD`, `householdr` for `MIGRATION_DATABASE_PASSWORD` and
`postgres` for `POSTGRES_PASSWORD`. The superuser's password is for administration only: nothing
connects with it.

### Changing a two-factor key

Add a new key from `openssl rand -base64 32` next to the old one, with the next version, and make that
version current. In `.env`:

```sh
TOTP_ENCRYPTION_KEYS=1:<old key>,2:<new key>
TOTP_ENCRYPTION_KEY_CURRENT=2
```

Then run `docker compose up -d`, and keep a copy of both: see [Backups](#backups).

From then on, the new key encrypts what is saved. What the old key encrypted stays as it is, so keep
the old key: without it, the codes of everyone who set two-factor up with it can't be checked. A
member's authenticator app moves to the new key only when they turn two-factor off and on again. A head
without a passkey adds one first, because they can't turn two-factor off without it. While it is off,
what only heads and guardians can do waits for them.

This counts the accounts that still need each version:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select version, count(distinct user_id) as accounts
  from auth.two_factors,
    unnest(array[split_part(secret, '\$', 3), split_part(backup_codes, '\$', 3)]) as version
  where verified group by version order by version"
```

Remove the old key from `.env` only when its version isn't listed any more. Keep your copy of it for
as long as you keep dumps from before that.

## 4. Put Caddy in front

`web` only listens on `127.0.0.1:3000`. With Caddy on the same server, this `Caddyfile` serves it on
your domain over HTTPS:

```caddyfile
{
	log default {
		exclude http.log.error http.handlers.reverse_proxy
	}
}

householdr.example.org {
	encode
	reverse_proxy 127.0.0.1:3000
}
```

Caddy passes on the visitor's address in `X-Forwarded-For`, which the app uses to limit failed
sign-ins per address; `ADDRESS_HEADER` and `XFF_DEPTH` in `.env` are already set for one proxy in
front. Another proxy works the same way, as long as it sets that header and terminates TLS.

Open pages hold a connection on which the app tells them that something changed. This `Caddyfile`
needs nothing for that. Another proxy must pass such an answer (`text/event-stream`) on as it comes,
without buffering it, and leave the connection open while something passes at least every 25 seconds.
Serve browsers over HTTP/2 or later, as Caddy does: over HTTP/1.1 they allow only a few connections
to a site at once, which open pages would use up.

The app compresses its scripts and styles, but leaves its pages to your proxy, as `encode` does here.
Another proxy should compress `text/html` and `application/json`, and leave alone `text/event-stream`
and what the app already compressed.

The app limits signing in, sending e-mails and making invitations. It doesn't limit requests in
general: that is up to your proxy, per address
([ADR-0031](adr/0031-the-proxy-limits-requests-in-general.md)). Set it up before you open an instance
to the internet, and count an IPv6 address by its /64 prefix. Caddy can't do it as it comes, so this
`Caddyfile` doesn't: it needs a build with a rate-limit module.

If your members can connect an assistant with "Allow"
([ADR-0053](adr/0053-connect-an-assistant-with-allow.md)), its requests come from its company's own
servers, so many people share an address. Give `/mcp` and `/oauth/token` a limit that leaves room for all of
them. The app limits both by itself, for each connection.

The app's logs name a page by its route, never by its address, and leave out the page someone came
from. If your proxy keeps an access log, keep neither the full address nor the `Referer` header in
it ([ADR-0012](adr/0012-privacy-and-data-protection.md) §2). Caddy's error log would keep addresses
too, so the first block of this `Caddyfile` leaves those lines out; do the same with another proxy's.
This matters most for the address a member gives their calendar app: whoever reads it in a log can follow
their tasks for as long as it works ([ADR-0041](adr/0041-your-own-tasks-in-your-calendar.md) §2).
Leave out the `Authorization` header too, as Caddy does by itself: it has the access key of a member's
own tool ([ADR-0025](adr/0025-public-api-and-connected-apps.md) §4).
Some pages take a head's answers in their address, such as whether the home has children, and tell
them that the answers aren't kept.

## 5. Create your household

Open the instance's address and choose “New here? Create a household”. The link to confirm your e-mail
address comes by e-mail, so this also shows that `SMTP_*` is right. No e-mail?
`docker compose logs worker` says why. Then invite the others from the household's page.

Anyone who can open the address can create a household of their own, apart from yours. To prevent that,
limit who can reach the instance in your proxy or your network. Or, once your household exists, block
`/sign-up/household`, with everything under it, and `/households/new` in the proxy. Don't block all of
`/sign-up`: people you invite confirm their address there before they get an account. They open the
link in that e-mail in the same browser as the invitation, or they end up on the blocked page.

## Suspending an account

When an account was taken over, its holder has lost every way in, or it is misused, you can suspend
it ([ADR-0018](adr/0018-household-safety.md) §8). Do that on evidence, never on a report alone. It is
signed out everywhere, can't sign in, and gets no e-mail or push until you lift the suspension. Its
households go on: where it was the only head, another adult with an account becomes head.

First set `ABUSE_CONTACT` in `.env`: the page of a suspended account says to contact you there.

This only shows what it would do, in ids and counts:

```sh
docker compose exec worker /nodejs/bin/node build/operator.js suspend --email person@example.org --reason taken-over --case 2026-1
```

Add `--confirm` to do it. The reason is `taken-over`, `lost-access` or `misuse`, and the case number is
your own, of letters, digits and hyphens: your notes belong there, not in the app. The app keeps both
until a year after the suspension ended.

- **`new head`**: the member who becomes head. They can act as head once they have two factors.
- **`paused`**: nobody is left who can run the household, so nothing is planned or sent for it until
  you lift the suspension.
- **`only guardian of`**: profiles of children without another guardian. A last line gives the accounts
  of children without another guardian, except those of the profiles above.

For `misuse`, write to the account's address yourself, as the app sends it nothing: what happened, which
rule it is about, how long it lasts and how to object, never who reported it. After a take-over or lost
access, send nothing ([ADR-0039](adr/0039-what-our-policies-promise.md) §4).

`suspend`, `lift` and `invite-head` take the account by its address, with `--email`, or by its id, with
`--account <id>`. `suspend` prints the id, and the list of suspensions below shows it. An address can
change; the id doesn't. Neither is proof of who someone is.

**When the account is a guardian's**, also look at the accounts of the children it guards. This lists
who guards each of them, the devices that are signed in and the passkeys, by the guardian's id. For a
guardian, the date is when they last confirmed something for the child, if they did: that they agree to
the use of the child's data, or only that they have parental responsibility. So the date alone doesn't
say that they agreed:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  with children as (select c.id, c.name from auth.accounts c
    join auth.account_guardians g on g.child_id = c.id where g.guardian_id = '<id>')
  select c.id as account, c.name, 'guardian' as what, a.email as which,
    (select max(p.given_at) from parental_consents p
      where p.child_account_id = c.id and p.given_by = a.id) as since
  from children c join auth.account_guardians g on g.child_id = c.id
    join auth.accounts a on a.id = g.guardian_id
  union all select c.id, c.name, 'device', concat_ws(', ', s.browser, s.system), s.created_at
  from children c join auth.sessions s on s.user_id = c.id where s.expires_at > now()
  union all select c.id, c.name, 'passkey', concat_ws(', ', k.browser, k.system), k.created_at
  from children c join auth.passkeys k on k.user_id = c.id order by 2, 1, 3, 5"
```

Go through it with another guardian, or with the person themselves once you are certain who they are:

- **Guardians**: first end the guardianship of someone who shouldn't have it, as
  [below](#ending-one-while-another-guardian-remains), or
  [move it](#when-the-child-has-an-account) if nobody else guards the child.
- **Devices and passkeys**: another guardian signs out the devices and removes the passkeys they don't
  recognise, on **Your children**. Without another guardian, suspend the child's account too, by its
  id. That signs out all its devices. Lift it once a guardian can act for the child again, and have
  them remove the passkeys right away.

This lifts it again, always:

```sh
docker compose exec worker /nodejs/bin/node build/operator.js lift --account <id>
```

The account signs in as before. Have them choose a new password with “Forgot your password?”, then
remove passkeys they don't recognise, sign out all other devices and make new recovery codes. If it
was the head of a household that went on, it is an adult member there now, and a head can propose it
as head again. Lifting doesn't reopen a household that was closed.

These list the suspensions there are, to review them every month:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select account_id, reason, case_number, suspended_at from auth.suspensions
  where ended_at is null order by suspended_at"
```

And these the households that are paused, by the id the next commands take:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select id from households where closed_at is null and household_paused(id)"
```

**A paused household** can come back in another way when its head can't recover the account
([ADR-0030](adr/0030-recovery-codes-for-every-account.md) §4). Once you are certain who they are, this
makes a link to give them, which works once, for 7 days. They accept it with another account, which
takes over their profile and the head role, and the household goes on. It isn't for someone you
suspended for misuse.

```sh
docker compose exec worker /nodejs/bin/node build/operator.js invite-head --household <id> --account <id>
```

Close a household that was paused for 6 months, or for 9 if someone came forward and it stays unclear
who they are. Without `--confirm`, this only shows since when it was paused. It is deleted 14 days after
you close it.

```sh
docker compose exec worker /nodejs/bin/node build/operator.js close --household <id>
```

**A household its heads deleted** can be restored by them for 14 days. Those days stand still while
every head who can restore it is suspended, until one of them can act as head again
([ADR-0012](adr/0012-privacy-and-data-protection.md) §6). This lists the households whose days stand
still, to go through every month:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select id, deletion_stopped_at from households
  where closed_at is not null and deletion_stopped_at is not null order by deletion_stopped_at"
```

Close one for good with `close`, as above, after the same 6 or 9 months. Its heads can't restore it
any more then, and it is deleted 14 days later.

**Someone who is suspended** can't leave a household, delete their account or download their data in the
app, but can ask you to ([ADR-0018](adr/0018-household-safety.md) §2). Do it once you are certain who
asks, within a month ([ADR-0012](adr/0012-privacy-and-data-protection.md) §6). These refuse an account
that isn't suspended, as its holder does this in the app, except `data` for
[a child's account](#the-data-of-a-childs-account) and `delete` for
[a child's account](#deleting-a-childs-account):

```sh
docker compose exec worker /nodejs/bin/node build/operator.js leave --account <id> --household <id>
docker compose exec worker /nodejs/bin/node build/operator.js delete --account <id>
umask 077
docker compose exec -T worker /nodejs/bin/node build/operator.js data --account <id> > data.json
```

Without `--confirm`, the first two only show what they would do: which households close and who becomes
head. `delete` also shows how many profiles and accounts of children are left without a guardian: a
profile and its account count once, and a child in two households twice. Tell the person that first,
and that a deleted account can't be brought back. If they agreed to the use of a child's data, that is
kept as proof, with their name and address. Ask how the households' history should show them: as
"Former member", or under their name with `--show-name`. Nobody gets an e-mail about it, so tell them
when it is done. Only if it closes a household do its other members with an account get one, a day
later: that the household has closed, not who closed it or why
([ADR-0035](adr/0035-members-are-told-when-their-household-closes.md)).

The file holds everything about the account, and `umask 077` lets only you read it. Hand it over in a
way only they can open, not by e-mail to the account's address, and then delete it. For every file, note
the date, the account, who asked and why: the app keeps no record of it.

### The data of a child's account

A child whose parents or guardians run their account can't download its data, and neither can they, so
a guardian can ask you for it ([ADR-0012](adr/0012-privacy-and-data-protection.md) §6). Once you are
certain that it is a guardian who asks, this lists the children whose accounts they guard:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select c.id as account, c.name, g.guardian_id as guardian from auth.account_guardians g
  join auth.accounts c on c.id = g.child_id join auth.accounts a on a.id = g.guardian_id
  where a.email = 'person@example.org'"
```

With both ids, this makes the file. The child's account needn't be suspended:

```sh
umask 077
docker compose exec -T worker /nodejs/bin/node build/operator.js data --account <id> --guardian <id> > data.json
```

It holds what a guardian may see: not how hard the child finds each task, the points that show it, IP
addresses or exact times, nor any household this guardian isn't in. Tell them so, and that the child can
download everything once they have made the account their own. Hand the file over as above. It is
refused while the guardian's own account is suspended. Someone who is 18 and whose account is still run
this way has no guardians any more: they can ask for their own file, with `data --account <id>` alone.

### Deleting a child's account

A child's guardians delete the account in the app, on **Your children**: a sole guardian at
once, and with more than one, once every one of them agreed there
([ADR-0033](adr/0033-ending-a-childs-managed-account.md)). They come to you when one of them can't
answer, such as a guardian who can't use their own account. This lists everyone who guards it:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select a.id as guardian, a.name, a.email from auth.account_guardians g
  join auth.accounts a on a.id = g.guardian_id where g.child_id = '<account of the child>'"
```

While the child is taking the account over, which takes 7 days, the guardians can neither delete it nor
change its birth date ([ADR-0043](adr/0043-taking-an-account-over-takes-7-days.md)). You can do both, by
the commands here and below, when the child asks for it or their safety needs it.

Be certain that every one of them agrees, or go by documented evidence, such as a court's decision
([ADR-0018](adr/0018-household-safety.md) §6). `delete --account <id>`, as above, then works without a
suspension, and `--show-name` changes nothing. Without `--confirm`, it shows the guardians who have to
agree, by the ids of their accounts. The child's profile stays in every household, with its
history. Someone who is 18 and whose account is still run this way asks for it themselves; their
memberships end as an adult's do, so their profile doesn't stay, and `--show-name` counts. Note the
date, the id, who asked and what you saw.

An account that is still run this way and has no guardian any more, as at 18, isn't deleted by itself
when nobody uses it, since there is nobody to warn. Once in a while, look for those that weren't used
for 24 months, and delete each as above:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select a.id as account, a.last_used_on from auth.accounts a
  where a.managed and a.last_used_on <= current_date - interval '24 months'
    and not account_suspended(a.id)
    and not exists (select from auth.account_guardians g where g.child_id = a.id)"
```

### Changing the birth date of a child's account

Guardians change it in the app, on the same page and in the same way, but not to a date that makes the
child 18 or older, nor while the child's account is suspended. Then they come to you. Be as certain as
above, and look at a document that shows the date. This changes the account and its profile in every
household together, and drops what the guardians were still deciding.

A child whose account is their own asks you for it themselves, as nobody changes it in the app then. Be
certain that it is them, and look at a document in the same way. The commands are the same:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  update auth.accounts set birth_date = '<YYYY-MM-DD>'
    where id = '<account of the child>' and birth_date is not null;
  update members set birth_date = '<YYYY-MM-DD>', version = version + 1
    where role = 'child' and account_id = '<account of the child>';
  delete from auth.guardian_requests where child_id = '<account of the child>'"
```

The first line must say `UPDATE 1`; the second counts the households. The default share the new age
gives counts at once, for the week that runs too. Someone who is 18 or older becomes an adult by
themselves within about an hour, and then has no guardians any more. Note the date, the id, who asked
and what you saw.

### Checking with a child who takes their account over

A child of the consent age can make their account their own, which takes 7 days
([ADR-0043](adr/0043-taking-an-account-over-takes-7-days.md)), also once they are 18
([ADR-0044](adr/0044-taking-an-account-over-takes-7-days-from-18-too.md)). From 18 nobody can report it, but
you can end it with a **no** as below, if they ask you to. A guardian can report that they don't think
their child asked for it, and it also counts as a report when the child wouldn't have the consent age in
a household's new country, or in one they join. The change then waits until you have checked with the
child. You have **14 days** from the report: without a decision, it ends, and the child can ask again.

If `ABUSE_CONTACT` is an e-mail address, you get an e-mail when a report comes in, and once more after 7
days. The worker also names each one in its log every day, as `take-over.to-check`. This shows them all,
by the account's id:

```sh
docker compose exec worker /nodejs/bin/node build/operator.js take-over
```

If a household's country asks a higher age than the child has, the command says so, here and when you
decide: the age that each of the child's households asks, by the household's id. It then waits for that
reason, and a guardian may have reported it too. A **yes** still counts, and no later change of a country
or household matters after it.

The child reads whom to write to. Check with the child themself, and ask no more than you need. Decide
**yes** only when both are clear:

- **It is them**, shown in a way that is neither the app nor the new address.
- **They name the new address** themselves. The command never shows it, and refuses another one. Don't
  tell anyone whether an address was right.

```sh
docker compose exec worker /nodejs/bin/node build/operator.js take-over --account <id> --decision yes --address <the address they named> --case 2026-1
docker compose exec worker /nodejs/bin/node build/operator.js take-over --account <id> --decision no --case 2026-1
```

Add `--confirm` to do it. After a yes, the account becomes the child's own when the 7 days are over, or
at once if they are, and nobody can report it again. A no ends it, and the account stays as it was. You
can still decide no after a yes until it is done, for instance when the child can't read the new mailbox
any more. The app tells everyone involved what happens, not why. Don't tell anyone that a guardian
reported it, or who: the app doesn't keep that. It keeps your decision and the case number for a year.

## Deleting the profile of someone without an account

Someone in a household may have no account: a head added them without one, or their account was
unlinked or deleted. If they object to their profile, you can delete it
([ADR-0012](adr/0012-privacy-and-data-protection.md) §6). So can a head in the app, if it never had an
account. Do it once you are certain who asks, within a month. For a child, a guardian asks. Until you
are certain, don't say whether there is a profile.

Ask for the name they go by in the household and the e-mail address of a member who has an account.
This lists the profiles that could be theirs, former members' included:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select m.household_id as household, m.id as member, m.name, m.role, m.left_at, m.had_account
  from members m join members other on other.household_id = m.household_id
  join auth.accounts a on a.id = other.account_id
  where a.email = 'person@example.org' and m.name ilike '%Sam%'
  and m.name <> '' and m.account_id is null and m.former_account_id is null"
```

This only shows what deleting it would do, in ids and counts:

```sh
docker compose exec worker /nodejs/bin/node build/operator.js delete-profile --household <id> --member <id>
```

- **`had an account before`**: a head may have unlinked it, for instance because the wrong person had
  accepted the invitation. So having had the account isn't enough. Be as sure as you can that you are
  talking to the person the profile is about: by something only they know, and by the address of that
  account. Its holder got an e-mail when it was unlinked. The app doesn't keep which account it was.
- **`Consent records kept`**: the proof of what a guardian confirmed or agreed to for a child, with the
  child's name and birth date. It is kept until a year after the profile and any account are gone.
- **`Guardians with a say`**: the accounts of a child's guardians. If one of them may disagree with
  whoever asks, settle that first: the command doesn't
  ([ADR-0029](adr/0029-guardians-approve-changes-to-a-childs-profile.md)).

Tell the person that first, and that it can't be undone. Add `--confirm` to do it. They are no longer in
the household, and their name is gone from it. What they did stays as a former member's, because the
others' balances depend on it. If they were still a member, the heads see in the app that a membership
ended, not why. Nobody gets an e-mail about it, so tell them when it is done.

It refuses a profile that an account is linked to (`has-account`), also a former member's whose account
is still there. Its holder does this in the app: they leave the household,
choose to show as “Former member” or delete their account. When
the account is suspended, use `leave` or `delete`, [as above](#suspending-an-account).

## Figures over all households

A command prints how well the app works over all the households of your instance, such as how much of
the plans gets done ([ADR-0052](adr/0052-insights-for-a-household-and-for-the-operator.md)). They are
for you: they stay on your server. It prints a figure only when at least 10 households are behind it,
so with fewer you see “too few households” everywhere. Don't run it before you have 10: it would read
every household and tell you nothing.

The feature is still being built: until it is released, the command answers `not-released`.

First say in your privacy policy what you use these figures for, and tell people ahead of the day the new
text takes effect. Set that day in `.env`, as `FIGURES_SINCE=2027-03-15`, and run `docker compose up -d`:
the day it **takes effect**, not the earlier one on which you told them. The command reports only on
months that began after it.

```sh
docker compose exec worker /nodejs/bin/node build/operator.js figures
```

It is always over the last finished month, in UTC. The worker's log says that it was made and for which
month, and nothing else is kept. Don't publish a report: a figure can still be close to one household's
own.

A head can switch it off for their household, with **Help improve Householdr** in the household
settings. **Someone who isn't a head** can object to you. Their part can't be taken out alone, so leave
out their whole household. Look up its id by the e-mail address of the person who asks:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select m.household_id as household from members m join auth.accounts a on a.id = m.account_id
  where a.email = 'person@example.org'"
docker compose exec worker /nodejs/bin/node build/operator.js figures-out --household <id>
```

Add `--confirm` to do it. The app doesn't show it to anyone, so don't tell the household who asked. If
they change their mind, `figures-in --household <id> --confirm` counts it again from the next full month.

## Signing everyone out

When you can't tell whose session someone else may have, you can end every session of everyone
([ADR-0017](adr/0017-security-baseline.md) §11). For one account, [suspend it](#suspending-an-account)
instead. After a break-in on the server, first follow the steps [below](#after-a-break-in). This only
shows how many it would end:

```sh
docker compose exec worker /nodejs/bin/node build/operator.js sign-out-everyone
```

Add `--confirm` to do it. Everyone is signed out on every device at once, and a device that was waiting
to be signed in from another one has to ask again. Links to reset a password stop working: whoever
needs one asks for a new one. Push notifications stop on every device until its holder turns them on
there again, and a calendar app or another tool that follows someone's tasks stops until they make a
new address or access key for it. Nobody gets an e-mail about it. Passwords, passkeys, two-factor and recovery codes stay as they
are, so everyone signs in as before, and so does anyone who knows someone's password.

### After a break-in

In this order:

1. **Close the way in**, or whatever you replace next leaks again.
2. **Replace the secrets** in `.env`, then run `docker compose up -d`:
   - `SESSION_SECRET`: a [new one](#changing-the-session-secret). Everyone has to sign in again.
   - The three database passwords: [in the database first](#changing-a-database-password), then in
     `.env`.
   - `SMTP_PASSWORD`: at your e-mail provider first, then in `.env`.
   - The two-factor key: [add a new one](#changing-a-two-factor-key) and **keep the old one**, so
     everyone's codes keep working. If you remove the old one, everyone who set two-factor up with it
     can't sign in with their password any more, only with a passkey or by a recovery code.
   - The VAPID keys: [a new pair](#vapid-keys-for-push-notifications). Push notifications then reach
     no device until its holder turns them on there again.
3. **Sign everyone out**: `sign-out-everyone --confirm`, as above.
4. **Tell everyone** to choose a new password, remove passkeys they don't recognise and make new
   recovery codes. Whoever has two-factor on turns it off and on again: until then, their app keeps
   the secret that the old key encrypted.

### Changing the session secret

`SESSION_SECRET` signs the cookies of the sessions. Change it when it may have got out: put a new one
from `openssl rand -base64 32` in `.env`, and restart:

```sh
docker compose up -d
```

Everyone then has to sign in again, as their cookies don't count any more. The sessions themselves
stay in the database, and their devices keep getting push notifications, so run
`sign-out-everyone --confirm` as well. The secret also keys what the app recognises browsers by and
counts attempts under: those counts start again, and at their next sign-in people get an e-mail about a
new browser. A sign-in under way has to start again, but links in e-mails and recovery codes keep
working. Two-factor has [keys of its own](#changing-a-two-factor-key).

## Changing who guards a child

For a child with an account, the guardians do this themselves in the app, on **Your children**: each can
invite another guardian, and step down while another remains
([ADR-0010](adr/0010-identity-invitations-and-childrens-accounts.md) §9). Nobody can remove someone else
there. The rest of this section is for when that isn't enough.

A head can't correct or delete a child's profile alone while another guardian has a say. They ask that
guardian in the app, and may come to you when that doesn't help, or about a former member's profile
([ADR-0029](adr/0029-guardians-approve-changes-to-a-childs-profile.md)). A guardian keeps that say when
a head removed them from the household, or while their account is suspended.

Change nothing on what one parent says. Ask for documented evidence, such as a court's decision
([ADR-0018](adr/0018-household-safety.md) §6). If it names another guardian, **move** the guardianship
to them, so that the child is never left without one. There is no command for it. Make a backup first
(below). This lists the profiles someone guards:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select g.household_id as household, g.member_id as child, m.name, g.account_id as guardian
  from profile_guardians g join members m on m.id = g.member_id
  join auth.accounts a on a.id = g.account_id where a.email = 'person@example.org'"
```

This finds the new guardian's account. Be certain whose account it is. To make the change, they need
to be a head in the child's household:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select id from auth.accounts where email = 'person@example.org'"
```

And this moves the guardianship of one profile:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  update profile_guardians set account_id = '<account of the new guardian>'
  where member_id = '<profile of the child>' and account_id = '<account of the old guardian>'"
```

It must say `UPDATE 1`. An error about a duplicate means that the new guardian is one already: then
delete that one row instead, with `delete from profile_guardians` and the same `where`. The child's
profile in another household and other children have rows of their own.

### When the child has an account

A child with a device of their own can have an account, which their guardians run. Move the guardianship
of **both**: each profile, as above, and the account. When the account is deleted, whoever guards it
guards the child's profile too, in each household they are a member of. This lists the accounts someone
guards:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select c.id as account, c.name, g.guardian_id as guardian from auth.account_guardians g
  join auth.accounts c on c.id = g.child_id join auth.accounts a on a.id = g.guardian_id
  where a.email = 'person@example.org'"
```

And this moves the guardianship of one:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  update auth.account_guardians set guardian_id = '<account of the new guardian>'
  where child_id = '<account of the child>' and guardian_id = '<account of the old guardian>'"
```

Here too it must say `UPDATE 1`. After an error about a duplicate, delete that one row instead, with
`delete from auth.account_guardians` and the same `where`. The child stays signed in on their devices.
Ask the new guardian to look through **Your children** right away, to sign out the devices
and remove the passkeys they don't recognise. If they have a password, they need two-factor
authentication on for that. A child who has made the account their own has no guardians on it, only on their profile.

### Ending one while another guardian remains

On the same evidence, and only while another guardian remains, you can delete someone's guardianship
instead of moving it, such as when a guardian doesn't know who joined. For the account:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  delete from auth.account_guardians g
  where child_id = '<account of the child>' and guardian_id = '<account of the guardian who stops>'
  and exists (select from auth.account_guardians o
    where o.child_id = g.child_id and o.guardian_id <> g.guardian_id)"
```

And for each profile of the child that they guard, as listed above:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  delete from profile_guardians g
  where member_id = '<profile of the child>' and account_id = '<account of the guardian who stops>'
  and exists (select from profile_guardians o
    where o.member_id = g.member_id and o.account_id <> g.account_id)"
```

Each must say `DELETE 1`. `DELETE 0` means that they don't guard it, or that nobody else does: then move
it instead. A link they made for another guardian stops working by itself. Ask the remaining guardians
to look through **Your children** right away, to sign out the devices and remove the passkeys they don't
recognise.

### Deleting a former child's profile

The profile of a child who was removed from a household, and whose account is unlinked or deleted, is
kept while a guardian still decides about it
([ADR-0012](adr/0012-privacy-and-data-protection.md) §5). To delete it sooner, be certain that every
guardian of the profile agrees, or go by documented evidence, as above. This ends their guardianship of
that profile, and **can't be undone**:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  delete from profile_guardians g where member_id = '<profile of the child>'
  and exists (select from members m where m.id = g.member_id and m.left_at is not null
    and m.had_account and m.former_account_id is null and not m.shows_name)"
```

It says how many guardians there were. Within a day, the app then deletes the name, the birth date and
all else the profile says about the child. `DELETE 0` means that it isn't such a profile, or that nobody
guards it, and changes nothing.

### When the child has no guardian left

Then there is nothing to move. On the same evidence, add the new guardian. This lists the children
without one in the households they are in, with their account, if they have one:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  select c.household_id as household, c.id as child, c.name, c.account_id as account from members c
  join members m on m.household_id = c.household_id join auth.accounts a on a.id = m.account_id
  where a.email = 'person@example.org' and c.role = 'child' and c.left_at is null
  and not exists (select from profile_guardians g where g.member_id = c.id)"
```

This adds them to the profile, and must say `INSERT 0 1`:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  insert into profile_guardians (household_id, member_id, account_id)
  select household_id, id, '<account of the new guardian>' from members
  where id = '<profile of the child>' and role = 'child'"
```

And this to the account, if the child has one. It also works on its own, when only the account has no
guardian. `INSERT 0 0` means that the account is the child's own, and needs none:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  insert into auth.account_guardians (child_id, guardian_id)
  select id, '<account of the new guardian>' from auth.accounts
  where id = '<account of the child>' and managed and birth_date is not null"
```

### Afterwards

If the child's account has a new guardian, forget the warning that it is deleted because nobody used
it, if there was one. The new guardian didn't get it, and is warned first, with 30 new days:

```sh
docker compose exec postgres psql --username postgres --dbname householdr --command "
  update auth.accounts set warning_queued_on = null, deletion_day = null
  where id = '<account of the child>'"
```

Ask the new guardian whether they agree to the child using the account
([ADR-0010](adr/0010-identity-invitations-and-childrens-accounts.md) §9). The records of who agreed
before stay as they are, as proof. Note the date, the ids, which evidence you saw and their answer. The
new guardian then makes the change in the app: to a profile as a head.

## Upgrading

There are no update checks, so watch the repository's releases and security advisories on GitHub
(**Watch → Custom**) to hear of new versions and security fixes
([ADR-0021](adr/0021-self-hosted-edition.md) §6).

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
before the upgrade. First take that version's `compose.yaml` and set its version in `.env` again, so
that the restore below starts the old version.

## Backups

The database holds everything. A dump while the instance runs:

```sh
(umask 077 && docker compose exec -T postgres pg_dump --username postgres --format custom householdr > "householdr-$(date +%F).dump")
```

It gets the date in its name, and only you can read the file. Check right away that the whole dump can
be read, which changes nothing:

```sh
docker compose exec -T postgres pg_restore --file /dev/null < householdr-YYYY-MM-DD.dump && echo "The dump can be read."
```

Keep dumps somewhere other than the server, and as private as the instance: they contain every
household's data.

A dump doesn't hold the settings in `.env`. Keep a copy of `TOTP_ENCRYPTION_KEYS` and
`TOTP_ENCRYPTION_KEY_CURRENT` somewhere safe, apart from the dumps: together they give away the
two-factor secrets. Without those keys, nobody's authenticator app can be checked. Accounts with
two-factor on then can't sign in with their password until the keys are back, and need a recovery
code to choose a new one with a reset link. A passkey still signs them in, and can turn two-factor
off.

To move to another server, set it up there with the same two-factor keys in `.env`, while the database
passwords may be new, start it with `docker compose up -d`, and restore a dump as below.

**Restoring first removes the database that is there**, tables a newer release added included, then
makes the one in the dump. So these commands first read the whole dump, and change nothing if that
fails. Then they stop the app and the worker, so nothing is connected to the database, and start
everything again only if the restore succeeded. Before that, they forget the warnings that an
account or household is deleted because nobody used it: someone may have come back since the dump.
Whoever is still away is warned again, with 30 new days. They also forget which children were taking
over their account, which one may have stopped since: whoever still wants to asks again
([ADR-0043](adr/0043-taking-an-account-over-takes-7-days.md)). Fill in the name of your dump:

```sh
dump=householdr-YYYY-MM-DD.dump
docker compose exec -T postgres pg_restore --file /dev/null < "$dump" &&
  docker compose stop web worker &&
  docker compose exec -T postgres pg_restore --username postgres --dbname postgres --clean --if-exists --create --exit-on-error < "$dump" &&
  docker compose exec -T postgres psql --username postgres --dbname householdr --set ON_ERROR_STOP=1 --command '
    do $$ begin
      update auth.accounts set warning_queued_on = null, deletion_day = null;
      update households set warning_queued_on = null;
      update members set deletion_day = null;
    exception when undefined_column then null; -- A dump from before there were any.
    end $$;
    do $$ begin
      delete from auth.take_overs;
    exception when undefined_table then null; -- The same.
    end $$' &&
  docker compose up -d
```

If it doesn't end with `web` and `worker` started, the restore failed. Once it has begun, it stops at
the first error and leaves the database half restored, so `web` and `worker` stay stopped. Fix the
cause, such as a damaged or incomplete dump, and run the same commands again: the restore drops the
database and creates it anew each time.

A dump also brings back the sessions that were in it: after restoring one from before you
[signed everyone out](#signing-everyone-out), do that again. The same goes for what you did by hand
since the dump, such as suspending or deleting an account or changing who guards a child: go through
your notes.
