# ADR-0037: A weaker way in never opens what a stronger one guards

- **Status:** Accepted (2026-12-26, Jens)
- **Date:** 2026-12-26
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2–§4, §6, §8 (signing
  in, two factors, device sign-in, sessions, recovery); [ADR-0017](0017-security-baseline.md) §1 (the
  bar); [ADR-0018](0018-household-safety.md) §8 (suspending an account);
  [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3 (factors);
  [ADR-0030](0030-recovery-codes-for-every-account.md) (recovery codes, coming back)
- **Supersedes:**
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md): §3, clarification of
    2026-10-09, that a passkey is enough for a head or guardian who also has a password (§1); §6, that
    a session in use never ends (§2); §8, that the e-mail link alone is enough for an account with a
    passkey and no two-factor (§1)
  - in [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3: that the password alone is a
    factor for an account with a passkey and no two-factor, and that the e-mail link asks for a code
    only if two-factor is on (§1)

## Context

Accounts start with a passkey, which is two factors (ADR-0010 §2). A password or an e-mail link is
one. An account is only as strong as its weakest way in, so a stronger way to sign in helps only if
the weaker ones don't lead to the same place.

## Decision

### 1. One rule for every way in

**An account with a passkey or two-factor can't be taken over with its password alone or its mailbox
alone.** In three places:

- **The e-mail link** also asks for a code, as it already does with two-factor on: a recovery code, or
  one from the app. An account with only a password needs just the link, as before. A link that undoes
  a recovery with a code (ADR-0030 §2) asks what it asked before.
- **Changing how the account signs in** (ADR-0028 §3): with a passkey and no two-factor, it takes the
  passkey, or the password with a recovery code.
- **The powers of a head or guardian** need two factors on *every* way in: with a password, two-factor
  is on; without one, a passkey is enough. Until then the powers wait, as in ADR-0010 §3. So a head with a
  passkey can still turn two-factor off, to move to another app for instance: their powers wait until it
  is on again, and the page says so first.

> **Clarification (2026-12-26):** two factors count for every session. Turning two-factor on signs out
> the account's other devices, and a device sign-in (ADR-0010 §4) that was approved but not collected
> yet lapses. The device it is turned on with stays signed in, and its year goes on (§2). The page says
> so first. The devices of children whose guardian turns it on stay signed in.

For everyone else a password alone still signs in; two-factor stays their choice (ADR-0010 §2).

What this asks of people:

- **A head loses their phone.** If the passkey syncs, nothing changes. If not, the e-mail link and one
  recovery code add a new passkey, and they are head again at once.
- **They have no codes either.** They come back as ADR-0030 §3 and §4 say: a head invites them again,
  or the operator does where there is no other head. The operator first suspends the old account of a
  head (ADR-0018 §8), once certain who they are. They keep their place and history in the household.
  The new account needs another e-mail address, unless the old account is deleted first, and
  guardianships and other households don't come along by themselves.
- **A head wants a password too,** say for a computer without passkeys. They also set up two-factor,
  confirming with their passkey, and type a code when they sign in there. Without a password it works
  too: they approve that computer from their phone (ADR-0010 §4).

### 2. A session lasts at most a year

- A session still ends after 30 days without use, or 90 for a child's managed account (ADR-0010 §6),
  and now also **one year** after signing in, however much it is used. Confirming it's you starts a
  new year.
- A child's device is then approved again once a year, unless it has a passkey.
- This is far longer than NIST SP 800-63B suggests. The app is used at home, for a minute at a time, by
  people who would otherwise keep a simpler password. Sensitive steps ask for a factor or a recent
  sign-in, and everyone can end any of their sessions.
- An account may have any number of sessions. All of them are on the security page.

### 3. Where we knowingly differ from ASVS level 2

ADR-0017 §1 sets level 2 as the bar. These are the exceptions:

| Requirement | What we do | Why |
|---|---|---|
| 7.5.2 | Signing a device out asks for no factor | Shutting someone out must not be held up; the harm is signing in again |
| 6.5.5 | A code from the app works for up to 90 seconds, once | Phones' clocks drift; wrong codes are slowed down |
| 6.2.12 | A new password is accepted when the list of breached ones can't be reached | An outage must not lock anyone out (ADR-0010 §2) |
| 6.1.2, 6.2.11 | No list of refused words, such as the app's name | At least 12 characters, the breach list and the waits do the work; a list stops few guesses and annoys |

## Alternatives considered

- **Let the e-mail link in without a code after 7 days**, as with a recovery code. It locks nobody out,
  but the warning would go to the mailbox the link went to.
- **Two-factor for every password.** One rule fewer, but ADR-0010 turned it down as a hurdle.
- **No password for heads.** Simplest, but it shuts out who works where passkeys don't.
- **Sessions of at most 90 days.** The tablet in the kitchen would ask four times a year, for little.

## Consequences

- The recovery codes matter more. The page that shows them says that without a passkey, they are needed
  to get back in.
- An instance without two-factor keys can't have a head with a password. The security page says so
  before one is added.
