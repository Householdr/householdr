# ADR-0035: Members are told when their household closes

- **Status:** Accepted (2026-12-24, Jens)
- **Date:** 2026-12-24
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10 (deleting an
  account), [ADR-0012](0012-privacy-and-data-protection.md) §6, §7 (deleting a household, children),
  [ADR-0014](0014-notifications-and-reminders.md) §2 (who is told what),
  [ADR-0018](0018-household-safety.md) §2, §8 (leaving)
- **Supersedes**, for a household that closes:
  - in [ADR-0012](0012-privacy-and-data-protection.md) §6 (clarification of 2026-12-22), that other
    members aren't told and that nothing is sent for it, and in §7 (clarification of 2026-10-08), that
    a child gets only the e-mails their account can't work without
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10,
    [ADR-0014](0014-notifications-and-reminders.md) §2 (both the clarification of 2026-12-22) and
    [ADR-0018](0018-household-safety.md) §2 (clarification of 2026-10-14) and §8, that leaving or
    deleting an account sends other members nothing

## Context

A household that closes is deleted 14 days later. Until then each member can still download their data
from it. Heads are told when a deletion starts, but nobody is told when the household closes. A member
finds out when they next open the app, which can be after everything is gone.

## Decision

- **A day after a household closes, each member gets one e-mail**, except whoever's action closed it.
  It says that the household has closed, when it is deleted, and that they can download their data until
  then, with a link to their account's page. Where a head can still restore it, it adds that, and that
  they then see it again when they sign in.
- **It doesn't say who closed it or why.** It goes out a day later, whatever the reason, so that leaving
  stays quiet (ADR-0018 §8).
- **However it closes**: by a deletion, or because someone leaves, steps down or deletes their account,
  also when the operator does that for them. Only a **paused** household that the operator closes
  (ADR-0030 §4) sends nothing.
- **Members** are those with an account of their own and a confirmed address, a child's included, in
  words a child of 13 understands. Not former members, suspended accounts or managed accounts. All of
  this is looked at when the e-mail is sent. A household restored by then sends nothing, and closing
  again starts the day again.
- In the list of ADR-0014 §2: *Household closed*, to its members, no push, by e-mail, without a choice.
- **The page says so beforehand**, wherever someone is about to close a household.

Starting a deletion stays as it is: the heads are told, and the activity log shows it to every member.

## Alternatives considered

- **Only the page in the app.** Whoever doesn't open the app in those 14 days finds out too late.
- **Only when there is a single head.** A second rule, while members lose the same data in both cases.
- **At once.** It would tell others the moment someone leaves.

## Consequences

- One more e-mail, once, a day after closing. That leaves 13 days to download the data.
- Texts that say nobody gets a message change where someone's action closes a household, in the app and
  in `docs/self-hosting.md`.
