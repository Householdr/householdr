# ADR-0025: A public API for your own tasks

- **Status:** Accepted (2026-12-28, Jens); that apps with an "Allow" button aren't there (§5) is
  superseded by [ADR-0053](0053-connect-an-assistant-with-allow.md), for the assistants it names
- **Date:** 2026-10-08, revised 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0006](0006-plan-lifecycle-and-completion.md) §4 (completing and undoing);
  [ADR-0008](0008-tech-stack.md) §4, §8 (no public API in v1; authentication data stays ours);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6 (recent sign-in);
  [ADR-0012](0012-privacy-and-data-protection.md) (personal data);
  [ADR-0014](0014-notifications-and-reminders.md) §2 (security e-mails);
  [ADR-0017](0017-security-baseline.md) §4–§5 (browser hardening, limits);
  [ADR-0023](0023-application-layer.md) §1, §6 (an API is an adapter);
  [ADR-0030](0030-recovery-codes-for-every-account.md) §2 (risky actions wait);
  [ADR-0037](0037-a-weaker-way-in-never-opens-a-stronger-one.md) (every way in);
  [ADR-0041](0041-your-own-tasks-in-your-calendar.md) (the calendar address, which this follows);
  [ADR-0026](0026-mcp-server.md) (AI assistants)
- **Supersedes:**
  - in [ADR-0008](0008-tech-stack.md) §4, that there is no public API in v1;
  - in [ADR-0017](0017-security-baseline.md) §4, that endpoints accept only same-origin requests, for
    `/api/v1` and `/mcp` only (§4)

## Context

People want their tasks in their own tools: a wall screen at home, Home Assistant, a small script, an AI
assistant. Today only the app itself can reach them. The calendar address shows your tasks in a calendar,
but only reads, and only calendars understand it.

[ADR-0008](0008-tech-stack.md) §4 left a public API for later, and [ADR-0023](0023-application-layer.md)
§6 decided its shape: another thin adapter over the same use cases.

The first draft of this ADR made every instance an OAuth server, on which any app could register itself.
Looked at again, that is a lot to build and keep safe before anyone has used it (Alternatives). The
calendar address has since shown a smaller way: one secret that you make yourself, that does little, and
that ends in the same places.

## Decision

### 1. Three things, for your own tasks only

A JSON API under **`/api/v1`**, on every instance, in the free core:

| Request | What it does |
|---|---|
| `GET /api/v1/tasks` | Your own tasks in the published plans of this week and the next, in every household you belong to |
| `PUT /api/v1/tasks/{id}/done` | Marks one of them done, by you |
| `DELETE /api/v1/tasks/{id}/done` | Undoes that |

- A task has an id, its name, when it can be done and its household's name. As in the calendar, it
  **never** has another member's name, points, balances or why you got it, and draft plans are left out.
- **A key that only reads** (§2) gets exactly what the calendar shows: not whether or when a task was done.
  Marking and undoing are refused for it. A key that may mark tasks done also gets whether each is open or
  done by you, never when. For that key, a task that someone else did for you is left out.
- Marking done is the same tap as in the app, with the same rules (ADR-0006 §4): it is credited to you
  only. Undoing works for what you alone did and logged yourself, within the plan week. Doing either
  twice changes nothing more.
- Any other task, whoever's it is, gives the same "not found" as one that doesn't exist. So does a task in
  a household that you left, or that is closed or paused.
- Each route calls one use case, which decides what is allowed. Errors are the use cases' codes, never
  translated text. A version only grows; a breaking change is a new version.

### 2. An access key that you make yourself

On the security page you can make an **access key**, and paste it into your tool. The tool sends it in the
`Authorization` header.

- You give it a name ("Kitchen screen") and choose what it may do. It only **reads**, unless you
  choose that it may also **mark tasks done and undo that**. You can have up to 5.
- It holds a random secret, shown once. We store only its **hash**, with the name, the choice and the day
  it was made.
- Making one needs a sign-in in the last 10 minutes, and waits during the 7 days after a recovery with a
  code. The account gets a security e-mail, without the key.
- An e-mail is easy to miss, so the app also shows a notice: on every device that is signed in, until it
  was seen on that device. It leads to the security page, which lists the keys with their name, what each
  may do, and from when until when it works.
- It works until you end it on that page, and for **one year at most**, like a session (ADR-0037 §2). The
  page shows until when.
- It also ends whenever the calendar address does: when all other devices are signed out at once, by you,
  by turning two-factor on, by a recovery or its undoing, or by a suspension. Unlike the address, it ends
  when you **change your password** too. Signing out one device leaves it. The security page says all of
  this. Deleting the account deletes it.
- **A key is not a way into the account.** It opens the three requests above and nothing else: no page,
  no settings, no sign-in, no export, and no head's or guardian's powers, whoever made it.

### 3. Who can have one

Accounts of people **18 or older**, exactly as for the calendar address (ADR-0041 §3): a managed account
only once its person is 18 **and** has taken it over. This is looked at on every request.

Before the button, the page says in full:

- Whoever has the key can do what you chose.
- The tool, and the company behind it, will know your tasks. That can be an AI company. It can be outside
  Europe, where your data may be less well protected, and we have no contract with it.
- An AI assistant acts on what it reads, and others in your household typed some of those task names. It
  can get things wrong, so check what it did.
- Use a key only in a tool of your own. In a work account, everyone there may be able to use it.

The button says that the person **agrees**, as for the calendar.

### 4. Requests

- The key is read from the header only, never from the address, and never appears in a log. These routes
  don't look at cookies, and send no permission for other websites to call them from a browser.
- A key that ended, never existed or belongs to a suspended account gives the same `401`. A household you
  left, or that is closed or paused, is gone from the list at once. Answers are never cached.
- No request, also not one that marks a task done, counts as using the account or opening the household
  ([ADR-0012](0012-privacy-and-data-protection.md) §5).
- The proxy limits requests, as everywhere ([ADR-0031](0031-the-proxy-limits-requests-in-general.md)).
  Besides, the app allows **300 requests an hour for each key**, for the API and MCP together, and answers
  `429` above that. The proxy can't tell keys apart, and a screen that asks every minute stays far below
  it. Making a key has the calendar address's limit.

### 5. Not in the first version

- Other members' tasks, the household's plan, balances and points.
- Marking a task done for someone else, or picking up someone else's.
- Swaps, absences and availability.
- Anything a head or guardian does.
- Messages to your tool when something changes: it asks again.
- Apps that connect with an "Allow" button instead of a key.

Each needs an ADR of its own that says who asked for it.

## Alternatives considered

- **OAuth, with an "Allow" button.** Nicer for people who never want to see a key, and the only way in for
  some assistants. But the authentication library has no OAuth server of its own any more. It is a
  separate package, with about seven tables and close to thirty endpoints, most of which we would have to
  close. Its access tokens can't be revoked in the usual set-up. Registering apps by themselves, which the
  first draft relied on, is deprecated in the current MCP specification. What replaces it has our server
  fetch a document from an address that the app names, while today it makes no outgoing request to let
  anyone in (ADR-0008 §8). Worth it once people ask; keys can stay beside it.
- **The device flow for scripts** (RFC 8628). The library's version stores its codes as they are, against
  SEC-7, and gives a script nothing that a key doesn't.
- **One key for each account**, like the calendar address. Ending the one on an old screen would then cut
  off every other tool.
- **Keys that never end.** A forgotten one would keep working for years.
- **What you see in the app, others' tasks included.** More useful for a shared screen, but one member
  would then send everyone's names and habits to a company the others didn't choose.
- **A last-used date for each key.** Helps to spot one you forgot, but it is one more record of what
  someone does. The name, the day it was made and the year's end are enough to begin with.
- **A Plus feature.** It is people's own data, in their own tool.

## Consequences

- **New personal data** (ADR-0012 §2): a key's hash, name, choice and day, account data on the basis of
  the contract, kept until the key ends. With it go the devices on which its notice was seen, and the count
  for the limit. *Download my data* lists the keys without the secret.
- ADR-0012 §8 gains the tool a member chooses. The privacy policy says it before the flag goes on.
- ADR-0014 §2 gains the security e-mail and the notice "an access key was made".
- The leave page mentions the keys, as it does the calendar address.
- No new dependency. One migration, for the keys and their notice.
- Pull requests, all behind one release flag, off by default:

  | | What | Size |
  |---|---|---|
  | 1 | Keys: the table, making, checking, limiting and ending them (§2) | Medium |
  | 2 | `GET /api/v1/tasks`, on what the calendar already reads | Small |
  | 3 | Marking done and undoing | Medium |
  | 4 | The security page, the security e-mail and the notice, the export and the leave page, in every language | Large |
  | 5 | The documentation of the API, and the privacy policy's text | Small |

  The MCP server comes after these ([ADR-0026](0026-mcp-server.md)).
