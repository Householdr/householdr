# ADR-0030: Recovery codes for every account, and the way back without them

- **Status:** Accepted (2026-12-23, Jens)
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0007](0007-onboarding.md) §2 (setup step 1);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2–§5, §8, §9 (signing in, recovery,
  invitations, guardians); [ADR-0018](0018-household-safety.md) §8 (suspending an account);
  [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §2, §3 (the way back, factors)
- **Supersedes:**
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md): §2, that recovery codes come
    with two-factor only (§1); §5, that only heads invite (§4) and that a person invited again takes
    over the burdens (§3); §8, that a recovery code works only after the e-mail link (§1), that a new
    invitation closes the old account (§3), and in its clarification of 2026-12-23, that the other
    passkeys and the password stay, where the link undoes a recovery (§2)
  - in [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md): §2, that nobody can invite
    someone again to a household they head (§4); §3, that "nothing of §8 changes" (§1)
  - in [ADR-0018](0018-household-safety.md) §8, clarification of 2026-12-22: that an account is closed
    when the person is invited again (§3), and that a paused household isn't closed (§4)
  - in [ADR-0012](0012-privacy-and-data-protection.md) §6, clarification of 2026-12-23, that a paused
    household's 14 days stand still, for one the operator closes (§4)
  - for the 7 days of §2: in ADR-0010 §3 and §4, ADR-0028 §3, ADR-0018 §2 and
    ADR-0012 §6, that what waits can be done at once

## Context

Someone who has lost their devices, passkeys and password, and can't read their mailbox any more, has
no way back into their account. A head can invite them again, but that closes the old account
(ADR-0010 §8), which may be in other households or guard children. An only head can't be invited by
anyone, so a household that is paused because of it (ADR-0018 §8) stays so for good.

Jens decided on 2026-12-23: "We should provide the user with 10 recovery codes upon account creation.
If a user doesn't have these codes to get back into their account, we end that link only."

## Decision

### 1. Ten recovery codes for every account

- Every account gets **ten single-use codes** when it is created, with or without two-factor. They are
  shown once, on the page after sign-up, to copy, download or print. The page says to keep them where
  only you can reach them, and can be passed. Managed accounts have none: their guardians are the way
  back (ADR-0010 §7).
- **The account's e-mail address and one code always get someone back in**, also with two-factor on.
  They set a new password or passkey, as with the e-mail link (ADR-0010 §8). All sessions end, and the
  account's address is e-mailed.
- With two-factor on, a code also still stands in for the app's code.
- The security page says how many are left and makes a new set, which asks for a factor (ADR-0028 §3).
  Using the last code shows ten new ones, so nobody runs out.
- Only hashes are stored. Wrong codes count as failed sign-ins (ADR-0010 §2).

### 2. Risky actions wait 7 days

- For 7 days after getting in with the e-mail address and a code, the account can't change its e-mail
  address or two-factor, make new codes (except after the last one, §1), remove a passkey, approve a device, delete itself or download its data, nor do what
  only heads and guardians can. This is **one state of the account**, checked in one place. Each
  refusal says from when it works.
- Plans keep running, as with a head without two factors (ADR-0010 §3). Leaving a household stays
  possible at once, unless that would close it.
- They sign in as usual meanwhile, with a code in place of the app if they lost it, and can add a
  passkey.
- **The e-mail link undoes the recovery:** in those days it also removes every password and passkey set
  since the first code, ends the codes and shows ten new ones. That ends the wait. The e-mail about the
  recovery says so.

### 3. A new invitation ends one link

- When a head invites someone again and another account accepts, **only the old account's link to that
  profile ends**, as with unlinking (ADR-0010 §5). The old account keeps its other households and its
  guardianships.
- The new account takes over the profile with its history and balance, and otherwise **starts fresh**:
  the comparison answers, the burdens learned from them, the notifications and the exact completion
  times from before don't go along.

### 4. When nobody in the household can help

- A **head who has lost everything** asks the operator, who suspends the account once it is certain
  whose it is, on documented evidence. The household then goes on under another head or adult, who can
  invite them again, or pauses (ADR-0018 §8).
- **The operator invites the only head of a paused household again**, once certain who they are. The
  new account takes over the head role too, and the household resumes. They act as head once they have
  two factors (ADR-0010 §3). This isn't for someone suspended for misuse.
- **The operator closes a paused household** at a monthly review: after **6 months**, or **3 months
  more** if someone has come forward and it stays unclear who they are. It is then deleted after 14
  days, as any closed household (ADR-0012 §6), also while its head is suspended.
- The page of every paused household says in one fixed sentence how long it is kept, without a reason.

## Alternatives considered

- **Also ask for the app's code** where two-factor is on. Whoever loses the phone loses the app with
  it. The 7 days protect the holder instead.
- **Let a code work only after a few days.** Someone locked out would wait, and §2 protects as well.
- **Close the old account at a new invitation**, as before. It could close another household, or end a
  guardianship, that has nothing to do with this one.
- **Keep a paused household for good.** Personal data would be kept without an end.

## Consequences

- Sign-up gets one page more.
- Someone who gets in with the e-mail address and a code can't act as head for a week,
  unless they use the e-mail link.
- Guardianships don't move to a new account by themselves. Another guardian can invite it (ADR-0010
  §9), or the operator changes them (ADR-0018 §6).
- Rare cases, such as restoring a household within its 14 days, are the operator's to do by hand.
- Suspension can be built, as this settles what it waited for (ADR-0018 §8).
