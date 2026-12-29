# ADR-0019: Live updates and concurrent edits

- **Status:** Accepted
- **Date:** 2026-10-04
- **Deciders:** Jens
- **Related:** [ADR-0006](0006-plan-lifecycle-and-completion.md) (plans, completions, swaps),
  [ADR-0008](0008-tech-stack.md) §4, §7, §9 (SvelteKit, offline queue, PostgreSQL),
  [ADR-0011](0011-accessibility-and-responsive-baseline.md) §6 (status messages, forms),
  [ADR-0017](0017-security-baseline.md) §2 (authorisation)

## Context

A household uses the app on several phones at once. When one member ticks off a task, the others
should see it without pulling to refresh; when two heads review the same draft, or two members tick
the same task, nobody's change should silently disappear.

This ADR decides how changes reach open screens, and how simultaneous changes are resolved.

## Decision

### 1. Live updates: Server-Sent Events that say "this changed"

- An open household page holds one **Server-Sent Events** stream (`EventSource`) for that household.
- An event says only **what changed**: a type and the IDs involved (`completion`, occurrence 123).
  It carries **no data**. The page reacts by invalidating the affected data (SvelteKit's
  `invalidate`), and the normal load functions fetch it again.
- So every byte of data still goes through the **one authorisation guard**
  ([ADR-0017](0017-security-baseline.md) §2), there is no second serialisation of the same data to
  keep in sync, and an event leaks nothing even if it went to the wrong place.
- The stream itself is authorised by the same guard when it opens, and the server closes it when the
  member's session ends or their membership does.

Changes that produce an event: completions and undos, assignments (re-allocation, swaps, head moves),
a plan published, draft edits (for heads reviewing at the same time), availability changes that affect
the plan, and household settings. Private data, such as burden answers, never produces one.

> **Clarification (2026-12-23):** an event has a type only, without IDs: a task done or undone, the
> plan, a draft, or the household's settings. The page loads again anyway, so an ID would add nothing.
> Drafts are announced to heads only, who alone see them. The server also knows whose action it was,
> only to tell that member's own pages that it was theirs.
>
> These give no event: a swap offered, declined or closed, which is between two members; planned days
> away, which change no plan yet; and someone leaving or deleting their account, though their tasks go
> to others, which shows when a page next loads ([ADR-0018](0018-household-safety.md) §8). "I can't
> today" that moves tasks says only that the plan changed, never whose doing it was or why.

### 2. Fan-out between server instances: PostgreSQL `LISTEN`/`NOTIFY`

- The transaction that makes a change also issues a `NOTIFY` with the household and the event; it is
  delivered only when the transaction commits, so an event never announces a change that was rolled
  back.
- Each `web` instance keeps one `LISTEN` connection and forwards events to its own open streams for
  that household. Any number of instances work without coordination, and no Redis is needed
  ([ADR-0008](0008-tech-stack.md) §9).
- The worker's changes (a published plan, a re-allocation) notify in the same way.

### 3. Connections that come and go

- `EventSource` reconnects by itself. After a reconnect the page **invalidates everything** it shows,
  since it may have missed events; there is no event history to replay.
- When a tab is hidden for more than a minute (Page Visibility API), the stream is closed; when the tab
  comes back, it reconnects and refreshes. This saves battery and server connections.
- A comment line every 25 seconds keeps proxies from closing idle streams. Streams run over HTTP/2
  through the reverse proxy, so many open tabs don't hit the browser's per-site connection limit.

> **Clarification (2026-12-23):** the server checks the session, the
> membership and the household again with every comment line, so a stream closes at most 25 seconds
> after they end.

### 4. Updates never pull the rug

Live changes follow the interaction rules of [ADR-0011](0011-accessibility-and-responsive-baseline.md)
§6:

- They never move focus or scroll position, and never reorder a list under someone's finger or cursor.
- A change worth knowing about ("Sam finished the dishes") is announced through the polite live region.
- **A form someone is editing is never replaced.** If its data changes underneath, a message says so
  and offers to load the new version; their input stays until they choose.
- No animated reordering when reduced motion is on.

### 5. Concurrent edits: versions, never silent overwrites

Editable records (tasks, schedules, household settings, shares, the assignments in a draft plan) have a
**version number**.

- A form sends the version it was loaded with. The server updates only if the version still matches
  (`UPDATE … WHERE id = $id AND version = $version`), and increments it.
- If it doesn't match, nothing is saved. The form comes back with a clear message ("Alex changed this
  a moment ago"), the current values, and the person's own input preserved, so they can compare and
  save again.
- Versions are kept **per record**: two heads changing different occurrences in the same draft don't
  conflict. Re-running the allocator on a draft is one transaction that bumps the versions it touches.

No locks, and no simultaneous co-editing of the same field: neither is needed for a household's edits.

### 6. Things that can't conflict, and the ones that resolve themselves

| Situation                                                                           | Resolution                                                                                                                                                                             |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The same completion sent twice** (a double tap, an offline queue replaying)       | Every completion carries an idempotency key; the second is ignored ([ADR-0008](0008-tech-stack.md) §7)                                                                                 |
| **Two members complete the same occurrence** at about the same time                 | The first is recorded. The second sees "Alex already did this" and can add themselves as having **done it together** ([ADR-0006](0006-plan-lifecycle-and-completion.md) §4), or cancel |
| **A swap is accepted after one of its occurrences changed** (completed, reassigned) | The swap no longer applies: it is closed with the reason, and both members are told                                                                                                    |
| **Ledger entries, activity log**                                                    | Append-only; nothing to overwrite                                                                                                                                                      |

> **Clarification (2026-12-23):** a swap can also close, as it is accepted, when none of its
> occurrences changed: because one of its tasks may no longer go to its proposer
> ([ADR-0002](0002-balance-ledger.md) §5, clarification). A swap that closes gives no reason, whatever
> closed it, which replaces "with the reason" in the table: the page says that it can't go through any
> more, and the proposer's notice that it no longer applies
> ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification).

> **Clarification (2026-12-29):** a swap no longer waits until it is accepted to close: it closes as
> soon as one of its occurrences is completed or reassigned, and nobody is told
> ([ADR-0002](0002-balance-ledger.md) §5, clarification). Whoever answers it at that moment is told
> that it isn't waiting for an answer any more. This replaces that row of the table.

### 7. Offline

Completions work offline and are queued ([ADR-0008](0008-tech-stack.md) §7). Other changes need a
connection: forms show that the app is offline and keep what was typed until it is back. Replayed
completions go through the rules of §6.

> **Clarification (2026-12-24):** a completion made without a connection is kept in the memory of the
> open plan page, and sent once there is a connection again. Nothing of it is stored on the device,
> so closing the page loses it, which the page says. Viewing the plan offline
> ([ADR-0008](0008-tech-stack.md) §7) isn't part of this.
>
> - **When it counts:** when it arrives, as every completion does, for settling the week and in the
>   history. After its week, it goes by the rules for that moment.
> - **Whose it is:** the server takes it only from the member who made it.
> - **Sending the same one twice:** this version sends no key. The second is ignored because its task
>   is done by then, which is what §6 and ADR-0008 §7 ask for. One case isn't covered: if the first
>   arrived without the page hearing so, and someone undid it before it was sent again, it is done
>   again, and can be undone again while its week lasts.

> **Clarification (2026-12-25):** signing out from the plan page loses what still waits too, so the
> page asks first, as before leaving it.

> **Clarification (2026-12-29):** opening or reloading a page of the app without a connection shows
> **a page of our own** instead of the browser's: the logo, that there is no connection, and _Try
> again_, a link to the same address. Viewing the plan offline still isn't part of it.
>
> - **What is kept for it:** that page in the language of the app, its style and the logo, in the
>   browser's Cache Storage. They are the same for everyone: nothing of a household, an account or
>   an opened page is kept, nor any address.
> - **When it shows:** only when a page is opened and no server can be reached. An answer of the
>   server goes through as it is, errors too. A form, what an open page asks for, a download, the
>   API, a calendar's address and a link with a token are never answered by it.
> - **Who has it:** every browser that opened the app once and can, as every page registers our
>   service worker now ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification). Each
>   release, and another language, replaces the worker and what it keeps, but only once no page of the
>   app is open any more, as sooner would cut off a page on its way. Until then this page stays in the
>   language it was in.
> - **An open page stays:** when a page that follows changes loads again (§3) and finds no connection, it
>   stays as it is, with what waits on it. It loads once more when its stream is back, when it hears of
>   a change, or a minute later. With live updates switched off, an open page behaves as before.

## Alternatives considered

- **Polling** every few seconds. Simplest, but either slow to show changes or wasteful, on every open
  phone, all day.
- **WebSockets.** Two-way, but we only need server-to-browser; WebSockets need more proxy and server
  handling and gain nothing here. Changes go up through normal form actions.
- **Sending the changed data in the event.** One request fewer, but a second path for data that would
  need its own authorisation and serialisation, and events would carry personal data.
- **Redis pub/sub** for fan-out. Standard, but a second stateful service for what `LISTEN`/`NOTIFY`
  already does.
- **Last write wins.** Simplest for concurrent edits, and it silently throws away someone's work.
- **Locking a record while someone edits.** Prevents conflicts, but leaves stale locks when a phone
  goes to sleep mid-edit.
- **Real-time co-editing** (CRDTs, operational transformation). Built for documents edited together
  continuously; a household's edits are small and rarely collide.

## Consequences

- Every editable table gets a `version` column, and every edit form carries it; a helper in the data
  layer makes the versioned update the default.
- Each change that others should see must issue its `NOTIFY` inside its transaction; the data layer
  provides one function for that, and tests check that the main changes emit their event.
- The reverse proxy must stream responses without buffering and allow long-lived connections (hosting
  ADR).
- Conflict and double-completion paths need end-to-end tests with two browser contexts.
