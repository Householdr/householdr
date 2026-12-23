# ADR-0030: Recovery codes for every account, and the way back without them

- **Status:** Draft
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0007](0007-onboarding.md) §2 (setup step 1);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1–§3, §5, §7–§9 (accounts,
  recovery, invitations, guardians); [ADR-0012](0012-privacy-and-data-protection.md) §2 (what is
  stored); [ADR-0014](0014-notifications-and-reminders.md) §2 (security e-mails);
  [ADR-0017](0017-security-baseline.md) §5 (limits);
  [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §2, §3 (the way back, factors)
- **Supersedes:**
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2, that recovery codes come
    with two-factor only (§1);
  - in ADR-0010 §5, that only heads make invitations (§6);
  - in ADR-0010 §8, that a new invitation closes the old account (§5), and that someone with only a
    recovery code left has lost everything (§2);
  - in [ADR-0018](0018-household-safety.md) §8, clarification of 2026-12-22, that an account is
    closed, and its guardianships end, when the person is invited again (§5), and that a household
    without another adult to run it stays paused and isn't closed (§7);
  - in [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §2, that nobody can invite
    someone again to a household they head (§6);
  - in ADR-0028 §3, "Nothing of §8 changes", and for 7 days after a recovery with a code, that a factor
    is enough for every change (§3).

## Context

Someone who has lost their devices, passkeys and password gets back in through the e-mail link of
ADR-0010 §8. Someone who can't read that mailbox any more has no way back. Recovery codes exist only
with two-factor on. What is left is a head's new invitation, which by ADR-0010 §8 closes the old
account. But that account can be in other households, be the only head of one, or guard children.

A household is **paused** while its only adults with an account are suspended (ADR-0018 §8,
clarifications). If its only head can't get their account back, nobody can invite them
again, and the pause has no end.

Jens decided on 2026-12-23: "We should provide the user with 10 recovery codes upon account creation.
If a user doesn't have these codes to get back into their account, we end that link only." And that
the operator invites the only head of a paused household again, once it is certain who they are, and
closes the household if nobody has come forward after 6 months. This ADR works out what that means,
and with it what ADR-0018 §8 still left to decide on 2026-12-23.

## Decision

### 1. Every account has ten recovery codes

- An account gets **ten single-use codes** when it is created, whether it starts a household or
  accepts an invitation. There is **one set**, with two-factor on or off: turning it on or off leaves
  the codes as they are.
- The security page says how many are left and when they were made, and makes a new set, which ends
  the old one. That asks for a factor (ADR-0028 §3) and sends the e-mail that a change of the
  two-factor settings does.
- An account without codes, because it existed before this, is offered them on the security page and
  once after signing in, where it can say no.
- **Managed accounts** have none: their guardians are the way back (ADR-0010 §7). A child gets them
  when taking the account over, or with an account of their own.

### 2. What a code does

| Two-factor | To get back in | At other times |
|---|---|---|
| **Off** | The account's e-mail address and a code. No e-mail link is needed | Nothing |
| **On** | The account's e-mail address, a code from the app **and** a recovery code | As now, a recovery code stands in for the app's code: after the password, with the e-mail link, and as part of a factor (ADR-0028 §3) |

- Getting back in means setting a **new password or passkey**, as the e-mail link does. It signs
  nobody in by itself. As every recovery, it ends **all sessions** and e-mails the account's address.
- With two-factor on, a recovery code alone never replaces both the password and the app. Someone who
  has neither, nor their mailbox, needs a new invitation (§5).
- The e-mail link stays as it is, and doesn't start asking for a code where two-factor is off.
- A code isn't a factor for a change on the security page while two-factor is off.
- A **suspended** account can't use one (ADR-0018 §8).

### 3. Seven days in which the mailbox still counts

For **7 days** after getting back in with a code, the account's e-mail address and two-factor settings
can't be changed, and no new codes can be made. The e-mail about the recovery says so, and that the
e-mail link of ADR-0010 §8 still works if it wasn't them. Using that link ends the 7 days at once. So
the account's holder can undo a recovery they didn't make, as long as they read their mail.

### 4. Showing, storing and limiting them

- **At sign-up**, the codes are the page right after the account is created: for a head between steps
  1 and 2 of setup, for someone invited before their household opens. It says in two sentences what
  they are for and that they are shown **once**. One button goes on, without a tick box or a test, so
  the page can be passed without saving them; new ones can be made on the security page.
- The codes are plain text in a list, in groups of four characters, that can be selected and read by a
  screen reader. **Copy**, **download** (a text file made in the browser) and **print** are offered
  with JavaScript, and copying is announced. Without it, the page itself can be selected, saved or
  printed. The file and the print name Householdr, not the account.
- A code has **16 characters** out of lower-case letters and digits, without ones that look alike.
  Spaces, dashes and capitals make no difference when typing it.
- Only a **hash** of each unused code is stored, with when the set was made. A used code's hash is
  deleted in the same step, so it works once. With this length a fast hash is enough, and no key has
  to be kept for it. The codes no longer depend on the keys of two-factor (ADR-0017 §7).
- **Limits**: a wrong code with an e-mail address counts as a failed sign-in, for that address and
  the IP address, with their waits (ADR-0010 §2, clarification). After a password it counts as now.
  The answer is the same whether the address has no account, the code is wrong or an app code is
  needed too.
- **Data** (ADR-0012 §2): the hashes and the date are account data on the basis of the contract (b),
  kept until used, replaced or the account is deleted. *Download my data* says how many are left and
  when they were made, never the codes or their hashes.

### 5. A new invitation ends one link

- When someone can't get back in, a head can make a new invitation for their profile (ADR-0010 §8).
  **When it is accepted with another account, only the old account's link to that profile ends**, as
  unlinking does (ADR-0010 §5), with the same recent sign-in, log entry and e-mail. Until then nothing
  changes.
- The old account **stays**: its other households, its role in them, its guardianships and its
  settings. If its holder gets back into it later, it no longer opens this household. Without
  anyone using it, it ends as any inactive account does (ADR-0012 §5).
- Accepted with the old account itself, because the person got back in after all, the invitation is
  used up and nothing changes.
- A head can't be invited again by another head (ADR-0018 §4). For the only head of a paused household,
  see §6.
- **Guardianships don't move** to the new account. Another guardian can invite it as co-guardian
  (ADR-0010 §9). If there is none, the operator changes it on documented evidence (ADR-0018 §6). For a
  suspended account they end only when it is deleted.

### 6. The only head of a paused household

- When they can't get their account back, **the operator invites them again** to their profile, once
  it is certain who they are, on documented evidence as in ADR-0018 §6. This is the only invitation the
  operator makes. It is an ordinary one (ADR-0010 §5): one link, once, for 7 days.
- Accepting it ends the old account's link to that profile (§5), without an e-mail to the suspended
  account. The new account takes over the profile **with its head role**, and acts as head once it has
  two factors (ADR-0010 §3). The household then resumes (ADR-0018 §8).
- The activity log shows that the operator made the invitation, without a reason or the suspension.
- It is for an account that someone else took. After a suspension for **misuse** the operator invites
  nobody: only lifting the suspension opens the household again.

### 7. When a pause ends without anyone

- The operator reviews every suspension each month. At the first review after a household has been
  paused for **6 months**, the operator **closes** it if nobody has come forward. No timer does it: it
  is a command, which first shows in ids and counts what will be deleted. A suspension lifted only so
  that the owner can recover the account (ADR-0018 §8), and set again, doesn't start the 6 months
  anew.
- **Someone came forward**, but it isn't certain yet who they are, or they object to the suspension:
  the household stays paused while that is looked into, for **3 months more** at most. Then it closes.
- **After a suspension for misuse** the same periods apply. The holder can ask the operator for their
  data, or to leave or delete the account, at any time (ADR-0018 §2).
- A closed household is **deleted 14 days later**, as any (ADR-0012 §6). Nobody in it can open it, so
  only the **operator** can restore it in those days, when it has become certain who the head is or the
  suspension proves unfounded. It is then paused as before, until the suspension is lifted or the
  invitation of §6 is accepted.
- **Nobody in the household is told** beforehand, by a message or on a page. The help pages say, for
  everyone, how long a paused household is kept.
- The **old account** loses only this household. It stays suspended, with its other households and
  guardianships, until the operator lifts the suspension or deletes the account. Children's accounts
  and their guardianships stay too, as when any household closes (ADR-0018 §2).

## Alternatives considered

- **Codes only with two-factor on**, as now. Whoever loses the mailbox and the device then loses the
  account, though nothing was wrong with it.
- **A code only together with the e-mail link.** It adds nothing where two-factor is off, as the link
  already gets someone in, and doesn't help who lost the mailbox.
- **With two-factor on, a recovery code alone.** It would help more people, but one printed code would
  then replace both factors, for heads and guardians too (ADR-0010 §3).
- **Two sets**, one for two-factor and one for getting back in. People would have to know which is
  which.
- **A waiting time before a code works.** Safer, but someone locked out waits for days, and §3
  protects the holder without it.
- **A tick box "I saved them", or typing one back.** It slows everyone's sign-up, and a tick proves
  nothing.
- **The old account is closed**, as ADR-0010 §8 had it. It could close another household, or end a
  guardianship, that has nothing to do with this one.

- **Closing a paused household by a timer.** Nobody would then look at whether someone is still trying
  to come back.
- **Keeping a paused household for good.** Personal data would be kept without an end or a purpose.

## Consequences

- Sign-up gets one page more. The first plan in under five minutes (ADR-0007 §2) stays the target.
- The codes matter as much as a password. The page says to keep them somewhere safe, and the security
  page's advice (ADR-0018 §8) adds making new ones.
- Recovery codes move out of the two-factor record of the authentication library into a table of
  their own. Nobody can sign up yet, so no codes of members have to be moved. `docs/self-hosting.md`
  changes with it: without the two-factor keys, recovery codes can still be checked.
- Suspension needs two commands more, to invite and to close or restore, which follow the app's own
  rules. The operator's log (ADR-0012 §2) also keeps when each was used, with the household's id until
  the household is deleted.
- Children in a household that closes lose its history without notice, as when any last adult leaves.
- A person can have two accounts for a while, with different addresses.
- Once accepted, the status lines of ADR-0010, ADR-0018 and ADR-0028 name what is superseded, and
  ADR-0014 §2's security row and ADR-0012 §2 get their additions.

## Open questions

Each has the recommended answer in the decision above:

1. With two-factor on, does getting back in need the app's code **and** a recovery code? (Yes, §2)
2. Are the address, two-factor and the codes fixed for **7 days** after a recovery with a code?
   (Yes, §3)
3. Can the page at sign-up be passed **without confirming** that the codes were saved? (Yes, §4)
4. Do guardianships **stay** with the old account? (Yes, §5)
5. After a suspension for **misuse**, does the operator invite nobody again? (Yes, §6)
6. If someone came forward and it stays uncertain who they are, does the household close after **3
   months more**? (Yes, §7)
7. Is **nobody in the household told** before it closes? (Yes, §7)
