# ADR-0044: Taking an account over takes 7 days from 18 too

- **Status:** Accepted (2026-12-28, Jens)
- **Date:** 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7 (growing up),
  [ADR-0018](0018-household-safety.md) §8 (a paused household, the operator),
  [ADR-0043](0043-taking-an-account-over-takes-7-days.md) (the 7 days)
- **Supersedes:**
  - in [ADR-0043](0043-taking-an-account-over-takes-7-days.md) §5 (*Turning 18*), that a take-over asked
    from 18 takes effect at once
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7 (*Growing up*, with its
    clarification of 2026-12-24), the same

## Context

At 18, someone's guardians no longer run their account, but it stays a managed one until they give it an
address of their own (ADR-0010 §7). Under 18 that takes 7 days (ADR-0043). From 18 it was to happen at
once.

## Decision

**Asked from 18, taking a managed account over takes the same 7 days: one rule for everyone, and time to
stop what one didn't ask for.**

- **The same as under 18** (ADR-0043 §1, §2): the 7 days start when they confirm the link sent to the new
  address, and until they are over the account stays as it is. They see it on every device where the
  account is signed in, and stop it there or with the link at the new address.
- **Nobody else is told or can stop it**, and no parent can report it, as they have no guardians any more.
  They themselves are told as in ADR-0043 §4, in the app, by push and at the new address.
- **No consent age** applies, so no change of country or household counts as a report.
- **The operator's command works the same** (ADR-0043 §3): it can end it until it is done.

## Alternatives considered

- **At once from 18**, as it was to be. Two rules for one change, and no time to stop it.

## Consequences

- Someone who turned 18 waits a week, once, for what needs an address of their own, such as being a head.
  A household that is paused until they can run it waits as long.
- An account that is taken over always goes the same way, which leaves less to build and to explain.
