# ADR-0029: Every guardian approves a change to a child's profile

- **Status:** Accepted (2026-12-23, Jens)
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, §9, §10 (turning 18,
  guardians, removing a child), [ADR-0014](0014-notifications-and-reminders.md) §2 (who is told what),
  [ADR-0018](0018-household-safety.md) §5, §6 (activity log, separated parents)
- **Supersedes**, for a child's profile without an account:
  - in [ADR-0012](0012-privacy-and-data-protection.md) §6, that any head can correct or delete it, and
    in its clarification of 2026-12-23, that making a child an adult is refused whatever date is sent
    with it
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9 and
    [ADR-0018](0018-household-safety.md) §6, that leaving a household changes nothing for a guardian

## Context

Any head can correct or delete a profile without an account (ADR-0012 §6), a child's included. But a
child has a guardian, and no guardian can remove another (ADR-0010 §9, ADR-0018 §6). Jens decided on
2026-12-23: "Both guardians have to approve changes to a child's profile." A guardian who left the
household themself no longer has a say there; one whom a head removed still does.

This is about a child's profile **without an account**.

## Decision

- **A head corrects or deletes a child's profile, unless another guardian has a say.** Then it is
  refused, with one sentence on the way on: that guardian makes the change if they are a head here, or
  the operator helps, on documented evidence (ADR-0018 §6).
- **Every guardian has a say, except one who left the household themself.** The activity log shows
  whom a head removed (ADR-0018 §5), so nothing new is stored. Where it doesn't show that they left
  themself, they keep their say.
- **Guardianship of a profile ends when it becomes an adult's.** At 18 any head can make that change,
  until the app does it by itself (ADR-0010 §7); the other guardians in the household are told in the
  app. A correction to a birth date that says 18 or older makes the profile an adult's too, and is a
  correction like any other.
- **Before a co-guardian can be invited** (ADR-0010 §9), a head can ask for approval: every other
  guardian with a say approves in the app, and no answer means no. The details are settled when it is
  built.

> **Clarification (2026-12-24):** the approval works as for a managed account
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10, clarification of 2026-12-24),
> with the same request:
>
> - A **head** asks, whether or not they guard the child. Every guardian with a say agrees, also one who
>   isn't in the household, except whoever asked. The last to agree carries it out, as the head who
>   asked: so only while that person still could.
> - The others have **7 days**. One who doesn't agree ends the request, and whoever asked can withdraw
>   it. There is **one request at a time** for a child.
> - A correction asks for the name and the birth date together, and the page shows what would change. A
>   date that says 18 or older says that the profile becomes an adult's. The request never says who
>   asks. It names the household to its members, and to any other guardian says that it is one they
>   aren't in (ADR-0018 §6).
> - Deleting takes a recent sign-in, from whoever asks and whoever agrees; correcting takes none, as it
>   does for a head alone.
> - The request goes when the child, or whoever asked, leaves the household, when the child gets an
>   account, and when the profile becomes an adult's.
> - The operator still helps when a guardian can't answer, and with a **former** member's profile.

Removing a child from the household stays as it is (ADR-0010 §10), and so does everything the plan
needs, such as shares, availability and acting for the child.

## Alternatives considered

- **Only tell the other guardian.** One head could then still end another adult's guardianship.
- **Build the approval now.** A profile has at most one guardian so far, so there is no second one to
  ask.

## Consequences

- When a guardian left the household themself, the heads who stay can delete the profile or make it an
  adult's. That ends the guardianship, and the guardian isn't told.
- While another guardian has a say, even a misspelt name waits for them. Heads can still set the
  child's share and allow tasks, so the plan stays fair.
- This comes before the flags of correcting and deleting profiles are turned on.
