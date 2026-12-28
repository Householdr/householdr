# ADR-0043: Taking a child's account over takes 7 days

- **Status:** Accepted (2026-12-28, Jens); in §5, that a take-over asked from 18 takes effect at once is
  superseded by [ADR-0044](0044-taking-an-account-over-takes-7-days-from-18-too.md) (2026-12-28)
- **Date:** 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, §9 (taking over,
  consent age), [ADR-0012](0012-privacy-and-data-protection.md) §2, §5 (what is stored, how long),
  [ADR-0014](0014-notifications-and-reminders.md) §2 (who is told what),
  [ADR-0018](0018-household-safety.md) §6, §8 (guardians, the operator),
  [ADR-0030](0030-recovery-codes-for-every-account.md) §2 (7 days for what is risky),
  [ADR-0033](0033-ending-a-childs-managed-account.md) (what guardians decide together)
- **Supersedes:**
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7 (*Growing up*, with its
    clarification of 2026-12-24), for a child under 18, that taking the account over takes effect as
    soon as the new address is confirmed
  - in [ADR-0014](0014-notifications-and-reminders.md) §2, that guardians are told only once a child
    took their account over
  - in [ADR-0018](0018-household-safety.md) §6, that guardians step back at once
  - in [ADR-0033](0033-ending-a-childs-managed-account.md), while a take-over is open, that guardians
    can delete the account or change its birth date

## Context

From the consent age, a child can take their managed account over from their guardians (ADR-0010 §7).
That is their own choice, and hard to turn back: the guardians no longer run the account, and every
session and passkey goes. Until now it happens at once, and the guardians hear of it afterwards. The
child and the guardians should have time to notice, and to say so if something isn't right, without a
guardian deciding for the child.

## Decision

**Taking the account over takes 7 days, and everyone involved is told right away. The child can stop it
at any time. A guardian can't, but can report that they don't think their child asked for it. The
operator then checks with the child, within 14 days. If it was the child, it goes ahead, and no guardian
can hold it up again.**

### 1. The 7 days

- The child asks as before (ADR-0010 §7). The page says first that their guardians will be told, that
  it takes 7 days, and whom to write to if that worries them (the abuse contact, ADR-0018 §8). They
  accept the terms there.
- The 7 days start when the child confirms the link sent to the new address. Until they are over, the
  account stays as it is: managed, with the same guardians, devices and passkeys. **Signing out its
  devices neither stops nor restarts them.**
- After 7 days the app makes the change by itself, within an hour, as ADR-0010 §7 describes it. The new
  address gets a link to make a way to sign in, and the reset link does the same later (ADR-0010 §8).
- There is **one at a time** for an account. For another address, the child stops it and asks again,
  within the limits that every new address has ([ADR-0017](0017-security-baseline.md) §5).
- It is the same for every child under 18, also one without a guardian.
- The pages on the child's devices don't show the new address. Neither it nor a report is in any file
  or page a guardian gets.

### 2. Stopping it

- The child stops it in the app, on any device where the account is signed in, or with the link in the
  e-mail to the new address, as the link that undoes a recovery (ADR-0030 §2). Nothing has changed then,
  and they can ask again at once.
- Once the operator found that it was the child (§3), the app's button is gone. The child can **still
  stop it at any time**, with the link at the new address, which the check confirmed is theirs.

### 3. A guardian's report

- While it is open, every guardian sees it on the page with their children, with a button to report "I
  don't think my child asked for this". It is no veto, and the page says so. It needs no more than being
  signed in, also in the 7 days after a recovery with a code (ADR-0030 §2), as it only has something
  checked.
- The 7 days go on, but the change **waits for the operator** if they end first. The operator checks with
  the child themself, asking no more than is needed. The child reads in the app, and at the new address,
  that this is being checked, and whom to write to.
- **It was the child:** it goes ahead, at once if the 7 days are over. It can't be reported again. For
  this the child has shown that it is them in a way that is **neither the app nor the new address**, and
  has named that address. Without that there is no decision.
- **It wasn't:** it ends. Anything more, such as suspending an account, is a decision of its own
  (ADR-0018 §8).
- The operator can **end it until it is done**, also after finding that it was the child, for instance
  when the child can't read the new mailbox any more.
- **No decision within 14 days** of the report: it ends, as no answer means no elsewhere (ADR-0033).
  Once the change is made on a wrong yes, the child can't turn it back. After a lapse they can simply ask
  again.
- **The operator is reminded**: the app e-mails the abuse contact, if that is an e-mail address, when a
  report comes in and again after 7 days without a decision, with the account's id only. The worker's
  log names the open checks, by id, every day.
- **Nobody is told who reported it**, and it isn't stored. The app says only that it is being checked.
  A child, or a guardian, shouldn't have to answer for it at home.
- The operator has one command for it. Without a decision it shows, in ids and dates, what is open. With
  one it asks for a case number, and to confirm. It never shows the new address: for a yes, the operator
  types the one the child named, and it is refused if that isn't it.

### 4. Who is told

| What happened | The child, in the app and by push on their devices | The new address | Every guardian, in the app, by e-mail and by push |
|---|---|---|---|
| It was asked, with the day it takes effect | ✅ | ✅ | ✅ |
| It is being checked | ✅ | ✅ | ✅ |
| It goes ahead after the check | ✅ | ✅ | ✅ |
| It ended: stopped, or after the check | ✅ | ✅ | ✅ |
| It is done | — | ✅ | ✅ |

Nobody can turn these off; push goes to devices where it is on (ADR-0014 §3). Those to guardians go to
all of them alike, and say neither which child nor which household, as all e-mails about a managed
account (ADR-0014 §2). They **never** hold the new address, a device or its place, nor why it ended.

### 5. What happens meanwhile

- **Guardians can't delete the account or change its birth date** while it is open, also not when all of
  them agree. The page says that this isn't possible while the child is taking the account over. What
  they had asked each other can't be agreed to until then, and lapses after its 7 days as usual
  (ADR-0033). The operator can do both, when the child asks for it or their safety needs it.
- **Unlinking** the account from a profile, **removing** the child from a household and a guardian who
  **steps down** or deletes their own account stay possible, and none of them ends it.
- **The age** is checked when it is asked and when the new address is confirmed, which starts the 7
  days, with the countries of the child's households then (ADR-0010 §9). From then on, if one of those
  countries changes, or the child joins another household, and they wouldn't have the consent age there,
  that **counts as a report** (§3). After the operator's yes, no such change matters any more.
- **Turning 18** changes nothing for one that is open, a check included. Asked from 18, when the account
  has no guardians any more, it takes effect at once, as before (ADR-0010 §7).
- **Suspending** the account ends it, as it does any change of address under way (ADR-0018 §8), and
  nobody is told. If the operator deletes the account, it goes along.
- It also ends if the new address has an account of its own by then.
- A **guardian who joins** meanwhile sees it as the others do. Suspending a guardian changes nothing.

### 6. What is stored

- **The open take-over**: the account, the new address, which terms were accepted, when it was asked,
  and, if it was reported, when, and what the operator decided. The basis is the contract (b), and for
  the report our legitimate interest (f) in protecting accounts. It is deleted as soon as it is done or
  ends.
- **The operator's log** keeps the account, the decision, its date and the case number for **1 year**
  after the decision, as for a suspension. The account's id leaves it with the account (ADR-0012 §5).

> **Clarification (2026-12-28):** The open take-over also keeps two dates, if it was reported: when
> everyone was told that it is checked, and when the operator was last told. The account keeps a yes or
> no: whether the app still has to tell the child that it ended (§4). It is kept until they press it away
> or ask again, or the account is gone.

## Alternatives considered

- **Every guardian agrees first**, as for deleting the account (ADR-0033). The child would need
  permission for what is their own choice, and a guardian who never answers would block it.
- **Let a guardian stop it.** That is the same veto, only later.
- **Confirm it on a device the child already uses**, without a wait. A new, lost or shared device would
  each need an exception.
- **Go ahead after 14 days without a decision.** A report would then mean nothing if nobody looked, and
  the change is hard to turn back. Asking again is easy.

## Consequences

- A child waits a week, once. They use the app as before meanwhile.
- The operator has to look at a report in time. An instance needs an abuse contact for that.
- Until it is done, a child who wants a copy of their data, a correction or the account deleted asks the
  operator.
- An account whose child asked can't be deleted by its guardians for a week, or up to three with a check.
- The wait isn't proof of who asks. It helps less where a child has one guardian and doesn't see the
  app, and on a self-hosted instance the operator can be a guardian themself.
- This comes before accounts for children are turned on.
