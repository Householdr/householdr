# ADR-0029: Every guardian approves a change to a child's profile

- **Status:** Draft
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6, §7, §9, §10
  (guardians, turning 18, removing a child), [ADR-0014](0014-notifications-and-reminders.md) §2 (who
  is told what), [ADR-0018](0018-household-safety.md) §5, §6 (activity log, separated parents)
- **Supersedes:** in [ADR-0012](0012-privacy-and-data-protection.md) §6, that any head can correct or
  delete a profile without an account, where it is a child's

## Context

Any head can correct or delete a profile without an account (ADR-0012 §6), a child's included. A
child's profile can have guardians, and no guardian can remove another (ADR-0010 §9, ADR-0018 §6).
But guardianship ends when the profile is deleted or becomes an adult's, which follows its birth
date, so a head's change can end another adult's guardianship.

Jens decided on 2026-12-23: "Both guardians have to approve changes to a child's profile." This ADR
works out what that means. Correcting and deleting profiles are both still behind their release
flags.

## Decision

### 1. What needs approval

This is about a child's profile **without an account**. It is still a head who makes the change.

| Change | Approval |
|---|---|
| Correcting the **name** | Yes |
| Correcting the **birth date**, also to one that makes them 18 or older (below) | Yes |
| **Deleting** the profile, also once the child was removed from the household | Yes |
| Making it an **adult's** | No: it is possible only once the birth date kept says 18, when it also happens by itself (ADR-0010 §7) |
| **Removing** the child from the household | No, as in ADR-0010 §10: guardianship and consent stay |
| Share, availability, constraints, and acting for the child | No: they are the plan's, not the profile's |

**When the date kept was wrong and they are 18 or older**, a head corrects the birth date to the right
one. That is one change: the page says that the profile becomes an adult's with it, and that the date
is then no longer kept, as adults have none (ADR-0012 §2). It is asked and made as any other
correction of the birth date, so with no one to ask (§2) the head makes it at once. Choosing *Adult*
without correcting the date stays refused while the date kept says they are under 18.

Deleting a whole household stays as in ADR-0012 §6. What may be changed about a child who has an
account is decided with managed accounts.

### 2. Who approves

- **Every guardian who is a member of the household**, except the head who asks. A head who isn't a
  guardian can ask, and then every guardian approves.
- With **no one to ask**, because the profile has no guardian or the head is its only one, the head
  makes the change at once, as now.
- A guardian who **isn't a member of the household** isn't asked or told anything, as they see nothing
  of it (ADR-0018 §6). While the profile has such a guardian, heads can still correct the name, with
  the approval of the guardians who are members. The birth date can't be corrected and the profile
  can't be deleted, since either could end a guardianship whose holder wasn't asked. The page says
  that this needs a guardian who can't be asked here, without saying who, and how to reach the
  operator, who decides on documented evidence as in ADR-0018 §6.
- Heads can always set the child's share, or allow a task below its minimum age
  ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, §4), so a wrong birth date never holds up
  a fair plan.

### 3. How it is asked

- The head fills in the change as now, and the page says who has to approve it. Nothing changes until
  every one of them has.
- Each guardian finds the request in the app: in their list of notifications, and with the child's
  profile while it stands. It shows who asks, and what would change, from what to what. They approve
  it or not, and are never asked why.
- Approving needs two factors (ADR-0010 §3) and a recent sign-in (ADR-0010 §6), as asking to delete a
  profile does.
- A request stands for **14 days**. Without every approval by then, it lapses and **nothing changes**.
  Whether a guardian said no or didn't answer, the head reads the same: it wasn't approved. They read
  it when the 14 days are over.
- There is one request for a profile at a time. Any head can withdraw it, and its notifications go
  with it.
- A request ends, with nothing changed, when what it rests on changes: the profile, its guardians or
  which of them are members, or when the head who asked no longer is one. A head who still is one
  reads the same then: it wasn't approved.

### 4. What is told and logged

- The other guardians hear of the change by being asked, **in the app only**, with no choice of
  channel (ADR-0014 §2, §3). The head who asked is told there that it was made, or that it wasn't
  approved.
- When nobody is asked, because the child is removed or the profile becomes an adult's, the other
  guardians who are members are **told** in the app.
- The activity log shows the change once it is made, as now (ADR-0018 §5). A request, and one that
  wasn't approved, aren't logged.

### 5. What is stored

With the household, for as long as the request stands: the profile, who asked and when, the new name
or birth date or that it is to be deleted, and which guardians answered, and how. It is on the same
basis as the child's profile (ADR-0012 §2), shown only as §3 says, and deleted when the request ends.
*Download my data* has the requests the account made or answered while they stand, with the child's
name as the file shows it (ADR-0012 §6), without the new values.

## Alternatives considered

- **Only tell the other guardians.** Less to build, but one head could still end another adult's
  guardianship.
- **Approval only for the birth date and deleting.** A misspelt name would then be corrected at once.
  Not chosen, because the decision is about every change to the profile, and one rule for the whole
  page is easier to understand.
- **Silence counts as approval.** Changes would never wait for long, but a guardian who was ill or
  away could lose their guardianship without knowing.
- **Asking a guardian outside the household, on their account's own page.** Nothing would be stuck,
  but it would show them something of a household they don't belong to, which ADR-0018 §6 rules out.

## Consequences

- A correction can take up to 14 days, or not happen. The household can go on planning meanwhile.
- With a guardian outside the household, a wrong birth date stays until they are a member again, step
  down (ADR-0018 §6) or the operator helps. Stepping down as the guardian of a profile isn't built yet.
- Inviting a co-guardian (ADR-0010 §9) isn't built yet either, so a profile has at most one guardian
  now. The rule already matters where another head corrects or deletes that profile.
- It replaces, in ADR-0012 §6's clarification of 2026-12-23 on making a child an adult, that this is
  refused whatever date is sent with it: a corrected date counts once it is approved, or at once when
  there is no one to ask.
- It comes before the flags of correcting and deleting profiles are turned on.
- Once accepted, ADR-0012's status says that §6 is superseded in part, and ADR-0014 §2 gets the
  request, its answer and the notices of §4 as rows of its catalogue.

## Open questions

Each has the recommended answer in the decision above:

1. Does a corrected **name** need approval too? (Yes, §1)
2. When the date kept was wrong and they are **18 or older**, is correcting it enough to make the
   profile an adult's, with the same approval, and at once when there is no one to ask? (Yes, §1)
3. Is **removing** a child from the household left to one head? (Yes, §1)
4. Is it right that the birth date and the profile are **fixed** while a guardian isn't in the
   household? (Yes, §2)
5. Does a request stand for **14 days**, and does no answer mean no? (Yes, §3)
