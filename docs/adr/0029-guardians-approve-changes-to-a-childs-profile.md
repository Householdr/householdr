# ADR-0029: Every guardian approves a change to a child's profile

- **Status:** Accepted (2026-12-23, Jens)
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3, §6, §7, §9, §10
  (two factors, a recent sign-in, turning 18, guardians, removing a child),
  [ADR-0014](0014-notifications-and-reminders.md) §2 (who is told what),
  [ADR-0018](0018-household-safety.md) §5, §6 (activity log, separated parents)
- **Supersedes**, for a child's profile without an account:
  - in [ADR-0012](0012-privacy-and-data-protection.md) §6, that any head can correct or delete it, and
    in the clarification of 2026-12-23 on making a child an adult, that this is refused whatever date
    is sent with it (§1);
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9 and
    [ADR-0018](0018-household-safety.md) §6, that a guardianship only ends when the guardian steps
    down, and stays whole after they leave the household (§1, §2).

## Context

Any head can correct or delete a profile without an account (ADR-0012 §6), a child's included. But a
child can have guardians, and no guardian can remove another (ADR-0010 §9, ADR-0018 §6). Jens decided
on 2026-12-23:

- guardianship ends when the profile becomes an adult's;
- "Both guardians have to approve changes to a child's profile";
- a guardian who left the household by themself has no say there any more, but one whom a head removed
  still has.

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

| The profile's other guardian | What a head can do |
|---|---|
| None, or they **left** the household by themself | Every change, at once |
| A **member** of the household | None of these changes: it is **refused** |
| **Can't be asked**: a head removed them, their account is suspended (ADR-0018 §8), or they were never a member | Correct the name, and the birth date to a **later** one. The rest is refused |

- The refusal says that the child has another guardian, or one who can't be asked here, and never more
  than that. It also says the way on: a guardian who is a head here can make the change themself.
  Otherwise the operator changes the guardianship on documented evidence (ADR-0018 §6), after which a
  head can make it.
- Someone **left by themself** when their membership ended without an entry in the activity log that a
  head removed or unlinked them. The log is kept as long as the household (ADR-0018 §5), so nothing
  more is stored. Once they are a member again, they have a say again.

This is enough while a profile has at most one guardian, also with a second head. §3 must be built
**before a co-guardian can be invited** (ADR-0010 §9).

### 3. With more guardians: asking for approval

- **Who:** every guardian who is a member of the household, except the head who asks. One who left by
  themself isn't asked and doesn't count. While there is one who can't be asked (§2), only the
  changes that §2 then allows can be made, with the approval of the others. Nobody outside the
  household is told of a request (ADR-0018 §6).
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
- **The same for a guardian whom a head removed.** They didn't choose to go, so they keep their say.

## Consequences

- **Once a guardian has left by themself, the heads who stay can end that guardianship:** it ends when
  they delete the profile or it becomes an adult's, and the guardian isn't told. Leaving alone still
  ends nothing (ADR-0018 §6). The child's own **account**, once there is one, and other households
  aren't touched.
- While a guardian can't be asked, the profile can't be deleted or get an earlier birth date. Heads can
  still set the share or allow a task below its minimum age
  ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, §4), so the plan stays fair.
- Deleting a whole **household** (ADR-0012 §6) still ends the guardianship of its profiles without
  asking a guardian who isn't a head.
- §2 comes before the flags of correcting and deleting profiles are turned on.
- Clarifications of the same day in ADR-0010 §6 and §9, ADR-0012 §2 and §5 and ADR-0014 §2 point here:
  the recent sign-in of an approval, the end of guardianship, the stored request and the notices.
