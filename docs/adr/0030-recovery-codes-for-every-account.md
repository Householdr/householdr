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
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md): §2, that recovery codes come
    with two-factor only and stand in only for the app's code (§1, §2); §3 and §4, that two factors are
    enough to act as head or guardian, and a recent sign-in to approve a device, for 7 days after
    getting in with a code (§3); §5, that only heads make
    invitations (§6) and that an invited person takes over the burdens (§5); §8, that someone with
    only a recovery code has lost everything (§2), and that a new invitation closes the old account
    (§5)
  - in [ADR-0012](0012-privacy-and-data-protection.md) §6: that only heads can restore a household,
    and that a deletion stands still for as long as a pause lasts (§7); for those 7 days, that someone
    can delete their account or download their data at any time (§3)
  - in [ADR-0018](0018-household-safety.md): §2, the same for those 7 days, and for leaving where it
    closes the household (§3), and that nobody can restore a household without a head (§7); §8,
    clarification of 2026-12-22, that an account is closed when the person is invited again (§5), and
    that a paused household isn't closed (§7)
  - in [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md): §2, that a new invitation is the
    next way back after signing in (§2), and that nobody can invite someone again to a household they
    head (§6); §3, that nothing of ADR-0010 §8 changes, that a new password or passkey always asks for
    a factor from before or the e-mail link (§2), and for those 7 days that a factor is enough for
    every change (§3)

## Context

Someone who has lost their devices, passkeys and password gets back in through the e-mail link of
ADR-0010 §8. Someone who can't read that mailbox any more has no way back. Recovery codes exist only
with two-factor on. What is left is a head's new invitation, which by ADR-0010 §8 closes the old
account. But that account can be in other households, be the only head of one, or guard children.

A household is **paused** while its only adults with an account are suspended (ADR-0018 §8,
clarifications). If its only head can't get their account back, nobody can invite them again, and the
pause has no end. An only head who lost every way in while nobody else took the account can't come back
either.

Jens decided on 2026-12-23: "We should provide the user with 10 recovery codes upon account creation.
If a user doesn't have these codes to get back into their account, we end that link only." One code is
enough to get back in, risky actions then wait 7 days, and the operator helps an only head who has
lost everything. This ADR works out what that means, and with it what ADR-0018 §8 still left to
decide.

## Decision

### 1. Every account has ten recovery codes

- An account gets **ten single-use codes** when it is created, whether it starts a household or
  accepts an invitation. There is **one set**, with two-factor on or off.
- The security page says how many are left, as does the page after using one, and suggests a new set
  when three or fewer are. Making one ends the old set, asks for a factor (ADR-0028 §3) and e-mails the
  holder. Using the **last** code shows ten new ones at once.
- **Managed accounts** have none: their guardians are the way back (ADR-0010 §7). A child gets them
  with an account of their own.

### 2. One code gets someone back in

- The account's **current e-mail address and one code** are enough, with two-factor on or off. The
  person sets a **new password or passkey**, as with the e-mail link (ADR-0010 §8), and signs in with
  it. It ends **all sessions** and e-mails the account's address.
- Otherwise a code does what it did: with two-factor on, it stands in for the app's code.
- The e-mail link stays as it is, and doesn't start asking for a code where two-factor is off.
- A **suspended** account can't use a code (ADR-0018 §8).

### 3. The seven days after getting back in with a code

- **What waits**, for everyone who got in with a code: changing the e-mail address or two-factor,
  making new codes, removing a passkey from before, approving a new device (ADR-0010 §4), deleting
  the account, downloading its data, and everything only heads and guardians can do. What waits is
  refused with the date from when it works. Plans keep running, as with a head who has no two factors
  yet (ADR-0010 §3). Leaving a household stays possible at once, unless it would close the household.
- **Signing in meanwhile:** with the passkey they set, or with the password. Two-factor stays on, so
  the password still asks for the app's code or another recovery code. Who lost the app uses their
  codes, and never runs out, as the last one shows ten new ones (§1). They can also **add a passkey**
  at once, which undoing removes again. After the 7 days they can set up two-factor again.
- **If it wasn't them**, the holder uses the e-mail link, or signs in with a passkey from before and
  chooses to undo the recovery. Within the 7 days that also removes every password and passkey set
  since the recovery, ends all codes, sessions and device approvals not collected yet, and shows ten
  new codes. Where the link asks for a code (ADR-0010 §8), any code from before the recovery counts,
  also one used since. The e-mail about the recovery says so.
- Getting in with another code during the 7 days starts them anew, and undoing then goes back to
  before the first.
- Undoing, or using the link, ends the wait at once. At other times the e-mail link does what it did,
  and nothing waits after it.

### 4. Showing, storing and limiting them

- **At sign-up**, the codes are on the page right after the account is created, shown **once**. It
  says what they are for, and to keep them where only you can reach them. One button goes on, without
  a tick box or a test: new ones can be made on the security page.
- They are plain text in a list, in groups of four characters, for selecting and for screen readers.
  **Copy**, **download** and **print** are offered with JavaScript, and copying is announced. Without
  it, the page itself can be saved or printed.
- A code has **16 characters** out of lower-case letters and digits, without ones that look alike.
  Spaces, dashes and capitals make no difference when typing it.
- Only a **hash** of each code is stored, with when the set was made. With this length a fast hash
  without a key is enough, so the codes don't depend on the keys of two-factor (ADR-0017 §7).
- A wrong code counts as a failed sign-in, with its waits (ADR-0010 §2, clarification). The answer is
  the same whether the address has no account or the code is wrong.
- The hashes and the date are account data on the basis of the contract (ADR-0012 §2), kept until used
  or replaced, those of §3 until the 7 days end, or until the account is deleted. *Download my data*
  has only the date and how many are left.

### 5. A new invitation ends one link

- When someone can't get back in, a head can invite them again to their profile (ADR-0010 §8). The
  account's holder is e-mailed **when the invitation is made**. **When another account accepts it, only
  the old account's link to that profile ends**, as unlinking does (ADR-0010 §5). If the old account
  accepts it, nothing changes.
- The **old account stays**, with its other households, its settings and its **guardianships**. It sees
  nothing more of this household. It ends as any inactive account does (ADR-0012 §5).
- The **new account** takes over the profile with its history and balance. The comparison answers and
  notifications from before are deleted with the link, so its burdens, which come from those
  answers, start again from the household's baseline, and exact completion times from before stay hidden. A child with an account of their own
  is invited in the same way, and the new account gets the birth date the old one had.
- Guardianships don't move by themselves. Another guardian can invite the new account (ADR-0010 §9).
  Otherwise the operator changes them on documented evidence (ADR-0018 §6), also where a guardian's
  account that nobody can use holds something up.
- A head can't be invited again by another head (ADR-0018 §4): see §6.

### 6. A head who has lost every way in

- They ask the operator, who **suspends** the account at their request once it is certain, on
  documented evidence, that it is theirs, also when nobody else took it. ADR-0018 §8 then applies: with
  another adult to take over, the role passes on, and a head can invite them again (§5).
- As the **only head of a paused household**, they are invited again **by the operator**, with an
  ordinary invitation (ADR-0010 §5). Accepting it ends the old account's link (§5), without an e-mail
  to the suspended account. The new account takes over the **head role** too, and the household resumes
  once it has two factors (ADR-0010 §3). The activity log names the operator, without a reason.
- After a suspension for **misuse** the operator invites nobody. Only lifting the suspension opens the
  household again.

### 7. When a pause ends without anyone

- At the first monthly review after a household has been paused for **6 months**, the operator
  **closes** it if nobody has come forward. If someone has, but it isn't certain who they are, or they
  object to the suspension, that is **3 months more** at most. The same goes after misuse. Lifting a
  suspension only for a recovery that doesn't succeed (ADR-0018 §8) doesn't start the time anew.
- It is a command that first shows in ids and counts what will be deleted, not a timer.
- The household is **deleted 14 days later** (ADR-0012 §6); those days don't stand still. Only the
  **operator** can restore it meanwhile, when a head can come back after all. It is then paused again.
- A deletion that had started before the pause stands still no longer than this: at that review its
  days run on.
- The page of every paused household says, in the same one sentence and without a reason, how long it
  is kept. No other warning is given.
- The old account loses only this household. Children's accounts and their guardianships stay
  (ADR-0018 §2).

## Alternatives considered

- **Codes only with two-factor on**, as now. Whoever loses the mailbox and the device then loses the
  account.
- **Also asking for the app's code** where two-factor is on. Whoever loses the phone loses the app with
  it, so the codes would fail those who need them. The 7 days of §3 protect the holder instead.
- **A code only together with the e-mail link.** It doesn't help who lost the mailbox.
- **A waiting time before a code works.** Someone locked out would wait for days, and §3 protects the
  holder without it.
- **The password alone signing in during the 7 days**, for who lost the app. It would switch
  two-factor off in all but name.
- **A tick box "I saved them".** It slows everyone's sign-up and proves nothing.
- **The old account is closed**, as ADR-0010 §8 had it. It could close another household, or end a
  guardianship, that has nothing to do with this one.
- **Keeping a paused household for good, or closing it by a timer.** The first keeps personal data
  without an end; with the second, nobody looks at whether someone is trying to come back.

## Consequences

- Sign-up gets one page more. The first plan in under five minutes (ADR-0007 §2) stays the target.
- Someone who gets back in with a code can't act as head for a week, unless they use the e-mail link.
- Recovery codes get a table of their own, outside the authentication library's two-factor record.
  Nobody can sign up yet, so none have to be moved.
- The operator gets commands to invite, close and restore, which follow the app's own rules. The log
  (ADR-0012 §2) keeps when each was used, with the household's id until it is deleted.
- Once accepted, the status lines name what is superseded. ADR-0012 §2, ADR-0014 §2 (the e-mails) and
  ADR-0018 §8 (making new codes, among its advice) get their additions.
