# ADR-0029: Every guardian approves a change to a child's profile

- **Status:** Draft
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3, §6, §7, §9, §10
  (two factors, a recent sign-in, turning 18, guardians, removing a child),
  [ADR-0014](0014-notifications-and-reminders.md) §2 (who is told what),
  [ADR-0018](0018-household-safety.md) §5, §6 (activity log, separated parents)
- **Supersedes:** in [ADR-0012](0012-privacy-and-data-protection.md) §6, for a child's profile:
  - that any head can correct or delete it;
  - in the clarification of 2026-12-23 on making a child an adult, that this is refused whatever date
    is sent with it (§1).

## Context

Any head can correct or delete a profile without an account (ADR-0012 §6), a child's included. But a
child can have guardians, and no guardian can remove another (ADR-0010 §9, ADR-0018 §6). Jens decided
on 2026-12-23:

- guardianship ends when the profile becomes an adult's;
- "Both guardians have to approve changes to a child's profile."

This ADR works out what that means for a child's profile **without an account**. What may be changed
about a child with an account is decided with managed accounts. Correcting and deleting profiles are
both still behind their release flags.

## Decision

### 1. Which changes, and when guardianship ends

| Change by a head | Needs every guardian |
|---|---|
| Correcting the **name** | Yes |
| Correcting the **birth date** | Yes |
| **Deleting** the profile, also once the child was removed from the household | Yes |
| Making it an **adult's** once the birth date kept says 18 | No |
| **Removing** the child from the household | No: ADR-0010 §10 and ADR-0014 §2 stay as they are |
| Share, availability, constraints, and acting for the child | No: they are the plan's |

- **The date was wrong and they are 18 or older:** the head corrects the birth date, and with that one
  change the profile becomes an adult's. It is a correction of the birth date like any other. Choosing
  *Adult* while the date kept says under 18 stays refused.
- **Guardianship of a profile ends** when it becomes an adult's: by that correction, or at 18. Until
  the app makes the change at 18 by itself (ADR-0010 §7), a head makes it by choosing *Adult*. The
  other guardians who are members of the household are then told in the app. This adds to ADR-0010 §9.
- **Consent records** stay with the profile, and their year starts when it is deleted, as now
  (ADR-0012 §5). If it is made a child's again, that asks for a new consent.

### 2. The first step: refuse what needs someone else

- A head makes the change **at once** when they are the profile's only guardian, or it has none.
- Otherwise it is **refused**. The page says that the child has another guardian, and the way on: a
  guardian who is a head here can do it themself. Otherwise the operator changes the guardianship on
  documented evidence (ADR-0018 §6), after which a head can make the change.
- A guardian who **isn't a member** of the household can't be asked. One whose account is
  **suspended** (ADR-0018 §8) counts the same, and the page doesn't say which it is. Heads can then
  still correct the name, and the birth date to a **later** one: neither can end a guardianship
  sooner.

This is enough while a profile has at most one guardian, also with a second head. §3 must be built
**before a co-guardian can be invited** (ADR-0010 §9).

### 3. With more guardians: asking for approval

- **Who:** every guardian who can be asked (§2), except the head who asks. One who isn't a member isn't
  told about it either, as they see nothing of the household (ADR-0018 §6). While the child has a
  guardian who can't be asked, only the changes §2 still allows can be made, with the approval of
  the guardians who can.
- **What the guardian sees**, in the app: who asks, what changes from what to what, and whether and
  **on which day** approving ends their guardianship. They say yes or no, once, and aren't asked why.
  It needs two factors and a recent sign-in (ADR-0010 §3, §6).
- **What the head sees:** only that it is waiting, and in the end whether it was made. Never who
  answered, or what.
- **How long:** 14 days. The change is made when the last guardian approves. After a no, or without an
  answer, it lapses after those 14 days and **nothing changes**.
- **Again:** there is one request for a profile at a time, and any head can withdraw it. After one that
  lapsed or was withdrawn, the next can be made 14 days later. After one that ended for another reason
  (below), it can be made at once.
- **It also ends**, with nothing changed, when the profile's name, birth date or role changes, it is
  deleted or linked to an account, the child is removed or turns 18, its guardians or which of them
  can be asked change, or who asked is no longer a head.
- **Logged and stored:** the activity log shows a change once it is made, as now. The request is kept
  while it stands: who asked and when, the new value, and the answers. After that, only the day it
  lapsed or was withdrawn, for the 14 days. It is on the same basis as the profile (ADR-0012 §2), and
  *Download my data* shows someone the requests they made or answered.

## Alternatives considered

- **Only tell the other guardians.** One head could then still end another adult's guardianship.
- **Approval only for the birth date and deleting.** A misspelt name would be corrected at once, but
  the decision is about every change, and one rule for the page is easier to understand.
- **Silence counts as approval.** Nothing would wait for long, but a guardian who was ill or away
  could lose their guardianship without knowing.
- **Building §3 now.** Nobody can be asked yet, as no profile has two guardians.

## Consequences

- A profile whose guardian left the household, or is suspended, keeps its birth date, or gets a later
  one, and can't be deleted, until they can be asked again or the operator changes the guardianship.
  Heads can still set the share or allow a task below its minimum age
  ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, §4), so the plan stays fair.
- Deleting a whole **household** (ADR-0012 §6) still ends the guardianship of its profiles without
  asking a guardian who isn't a head.
- §2 comes before the flags of correcting and deleting profiles are turned on.
- Once accepted, ADR-0012's status says what is superseded. ADR-0010 §6 and §9, ADR-0012 §2 and §5 and
  ADR-0014 §2 get clarifications: the approval and its recent sign-in, the end of guardianship, the
  stored request and how long it is kept, and the notices.

## Open questions

Both have the recommended answer in the decision above:

1. While a guardian **isn't in the household**, can the profile not be deleted, nor get an earlier
   birth date? (Yes, §2)
2. Is **§2 enough to start with**, with §3 only before co-guardians? (Yes)
