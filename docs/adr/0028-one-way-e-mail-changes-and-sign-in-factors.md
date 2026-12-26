# ADR-0028: E-mail address changes are one-way, and sign-in changes ask for a factor

- **Status:** Accepted (2026-12-22, Jens); in §2, that nobody can invite someone again to a household
  they head, and in §3, that nothing of ADR-0010 §8 changes and, for 7 days after a recovery with a
  code, what can be done at once, are superseded by
  [ADR-0030](0030-recovery-codes-for-every-account.md); in §3, for an account with a passkey and no
  two-factor, that the password alone is a factor and that the e-mail link asks for no code, are
  superseded by [ADR-0037](0037-a-weaker-way-in-never-opens-a-stronger-one.md)
- **Date:** 2026-12-22
- **Deciders:** Jens
- **Related:** [ADR-0007](0007-onboarding.md) §2 (securing a new head's account);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1 (the address is the identity
  and the recovery channel), §2 (sign-in methods), §3 (two factors for heads and guardians), §5
  (unlinking an account), §6 (a recent sign-in), §7 (managed accounts), §8 (recovery), §9
  (guardians); [ADR-0012](0012-privacy-and-data-protection.md) §3 (what heads and guardians see),
  §5 (retention); [ADR-0014](0014-notifications-and-reminders.md) §2 (the security e-mails);
  [ADR-0017](0017-security-baseline.md) §2 (the session guard), §5 (the link to a new address,
  clarification); [ADR-0018](0018-household-safety.md) §1, §2, §3, §4, §6, §8 (with its
  clarification on suspending a head)
- **Supersedes:** in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6, that a
  sign-in in the last 10 minutes is enough to change the e-mail address, password, passkeys or
  two-factor settings (§3)

## Context

An adult signs in with their e-mail address, and resets a forgotten password through it
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, §8). The security page changes
the address within 10 minutes of the last sign-in or confirmation (ADR-0010 §6). A link goes to the
new address ([ADR-0017](0017-security-baseline.md) §5, clarification), and the account, signed in,
confirms the change there (ADR-0017 §2). The previous address is then told
([ADR-0014](0014-notifications-and-reminders.md) §2).

Someone other than the owner can make that change: through a stolen fresh session, a phone left
unlocked just after signing in, or a password they know. In the same 10 minutes they can also remove
the owner's passkeys, add one of their own and change the password. A reset link then goes to the
new address, so the owner may have no way left to sign in.

The question was whether the notice to the previous address should carry a link to change the
address back. Two other people can read a previous address: someone a member is getting away from,
who reads the mailbox the member leaves ([ADR-0018](0018-household-safety.md) §1), and whoever gets
an address after it was given up, with a job, a school, a provider or a domain.

## Decision

### 1. Nothing changes an address back from the previous one

- An e-mail address change is **one-way**. The notice to the previous address carries no link, and
  nothing lets the previous address act on the account.
- **The notice never names the new address.** A member getting away from someone who reads the old
  mailbox would otherwise hand them the new one ([ADR-0018](0018-household-safety.md) §1). Heads see
  the addresses of their own household's members, and guardians those of their own children
  ([ADR-0012](0012-privacy-and-data-protection.md) §3), so this protects the member only from a
  reader who isn't a head of a household they share, or their guardian.
- The address a managed account replaces when a child takes it over is never mailed
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, clarification), so it gets no
  notice.

### 2. The way back for someone who didn't make the change

- The notice says what to do if it wasn't them. First get in: sign in with a passkey if they still
  can, or use a device that is still signed in. Then, as [ADR-0018](0018-household-safety.md) §8
  advises when someone else may have access: sign out the other devices, change the password, and
  remove the passkeys and two-factor they don't recognise. Last, change the address back on the
  security page, which sends a link to their address like any change. Every step but signing out
  asks for a factor (§3).
- Without any way to sign in, they come back as ADR-0010 §8 says for "lost everything", in each
  household where they aren't a head: a head invites them to their profile again, and they link a
  new account that keeps their household history. Nobody can invite them again to a household they
  head (ADR-0010 §5, ADR-0018 §4). There they report the account to the operator, who suspends it
  on evidence (ADR-0018 §8, clarification). Where another adult with an account who isn't
  suspended is left, its head role then passes on, and a head can invite them again. Otherwise the
  household is paused, as ADR-0018 §8, clarification, sets out. Where it wasn't paused, lifting the
  suspension gives the role back if it proved unfounded or the owner recovered the account.

> **Clarification (2026-12-23):** lifting a suspension doesn't give the head role back; a head can
> propose the person as head again ([ADR-0018](0018-household-safety.md) §8, clarification).

§1 and §2 record what the accepted ADRs already imply: ADR-0010 §1 and §8 and ADR-0018 §2 give the
previous address no power over the account.

> **Clarification (2026-12-23):** the notice's steps also say to make new recovery codes
> ([ADR-0030](0030-recovery-codes-for-every-account.md) §1), after the passkeys and two-factor and
> before changing the address back. Where it sends a head to the operator, it gives the account's id
> as the reference to report it with. The id names nobody and gives no access.

> **Clarification (2026-12-23):** in the notice's steps, signing out the other devices comes after
> removing the passkeys and two-factor, and before making new recovery codes. The other security
> e-mails that say to remove passkeys keep that order.

### 3. Changing how an account signs in always asks for a factor

- **Every change to an account's e-mail address, password, passkeys or two-factor settings asks for
  a factor the account had before the change**, however recent its sign-in: one of its passkeys,
  or its password with a two-factor or recovery code if two-factor is on. That includes adding a
  passkey and turning two-factor on, and the passkey a new device offers to create after a device
  sign-in ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §4). A sign-in in the
  last 10 minutes is no longer enough for these (ADR-0010 §6).
- The rest of ADR-0010 §6 stays: deleting the account, approving a device, and a head removing a
  member or handing over the head role ask to confirm only when the sign-in is older than 10
  minutes.
- An account's first sign-in method, made when the account is created (ADR-0010 §1), is outside
  the rule, since there is nothing to ask for yet. Securing a new head's account in onboarding step
  1 ([ADR-0007](0007-onboarding.md) §2, ADR-0010 §3) is inside it: an account made with a password
  gives it again to add a passkey or turn two-factor on.
- **Recovery stays as ADR-0010 §8 has it**: a forgotten password is reset, and someone who has lost
  every passkey adds one, through its e-mail link, with a two-factor or recovery code if two-factor
  is on. Nothing of §8 changes.
- Managed accounts are outside the rule: their sign-in methods are their guardians'
  (ADR-0010 §7).

A stolen session or an unlocked phone alone can then no longer change how the account signs in, so
it can't take the owner's way back in.

## Alternatives considered

- **A link in the notice that changes the address back, for 7 days.** Drafted in full in this ADR's
  pull request, and rejected. Changing it back would have ended every session, removed the passkeys
  and two-factor set up in a window starting 24 hours before the change was asked for, and replaced
  the password on the page. Two-factor from before that window would have been asked for, and the
  link would have kept the address to restore, reserved for the account, with a copy of that
  two-factor set-up. It was rejected for two reasons:
  - **Whoever reads the old mailbox could take the account from a member getting away.** For 7
    days they could change the address back, set a password and hold the account. With it come
    every household the member is in, with its members, plans and the days the member is away; the
    account's security records of the last 90 days
    ([ADR-0012](0012-privacy-and-data-protection.md) §5), with each sign-in's approximate location,
    which only the account owner sees ([ADR-0018](0018-household-safety.md) §3); and any powers of a
    head or guardian, over children's accounts too
    ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9). It would also have
    superseded ADR-0018 §2 in part.
  - **It needed eight further decisions** for a case the re-invitation of ADR-0010 §8 already
    covers for members who aren't heads (PRIN-2): which two-factor counts, whether a password-only
    account must give a factor from before the window, the 7 days, the 24 hours, what happens to
    those security records, whether a later change ends a link, keeping the old address reserved,
    and removing rather than restoring the sign-in methods.
- **Name the new address in the notice**, so the owner knows where the account went. A member who
  changes their address to get away from someone who reads the old mailbox would hand them the new
  one ([ADR-0018](0018-household-safety.md) §1).
- **Let the previous address keep signing in for a while.** Whoever reads the old mailbox could
  reset the password through it and hold the account, as with the link. And two addresses would
  sign in to one account, so every rule that reads "the account's address" (invitations, rate
  limits, resets) would need a second answer.
- **Give the account back on request to the operator**
  ([ADR-0018](0018-household-safety.md) §8). The operator can't tell the owner from whoever made the
  change, and ADR-0010 turned down the identity checks a support desk would need. A suspension
  (ADR-0018 §8, clarification) gives the account to nobody.
- **Accept that a taken head's account keeps its role and guardianships.** Nobody in the household
  could act on it (ADR-0018 §4, §6), and the household would have that account as its head for
  good. §3 makes taking an account harder, and the operator's suspension stops it acting as head
  (ADR-0018 §8, clarification).
- **Let a head invite a co-head again whose account was reported stolen.** Any head could then take
  another head's place by reporting their account, which ADR-0018 §4 rules out: nobody can take
  the household from the other.
- **Keep adding a passkey and turning two-factor on at ADR-0010 §6.** A passkey added from a stolen
  session would then be the factor for every other change. And two-factor turned on with someone
  else's authenticator would lock out an owner who has only a password, since both their sign-in
  and their reset (ADR-0010 §8) would ask for its code.

## Consequences

- A member getting away keeps what a one-way change gives them: whoever reads the old mailbox learns
  only that the address changed.
- A session alone, stolen or left open, can no longer change the address, the password, passkeys
  or two-factor. Someone who knows the password still can, with the code where two-factor is on.
  That includes a head or guardian who keeps a password without two-factor beside a passkey
  (ADR-0010 §3, clarification): their password alone signs in and is a factor, as for a member
  with only a password.
- A stolen fresh session can still approve a device of its own, since that stays at 10 minutes, and
  keep it signed in until the owner signs it out (ADR-0018 §2). It can no longer change the owner's
  sign-in methods from there.
- Every such change asks for a passkey tap, or the password, with a two-factor or recovery code
  where two-factor is on. A member with only a password types it again to add a passkey, even
  straight after signing in, in onboarding step 1 too. A member with only passkeys who signs in on
  a new device by approval gives a passkey from another device, such as their phone, before the new
  device gets one of its own. Only someone with no passkey left adds one through the e-mail link of
  ADR-0010 §8.
- An owner who has lost every way to sign in loses the account itself: its passkeys, devices and
  settings. Where they weren't a head, a head's new invitation gives them back their place and
  history in that household (ADR-0010 §8). Where they were a head, they report the account to the
  operator, who suspends it on evidence (ADR-0018 §8, clarification). Its head role then passes on,
  and a head can invite them again and propose them as head (ADR-0010 §3), unless no other adult
  with an account who isn't suspended is left: then the household is paused, as ADR-0018 §8,
  clarification, sets out. The taken account keeps its guardianships, which it can't use while
  suspended, until it is closed; a change of guardianship on evidence follows ADR-0018 §6.
- The security row of [ADR-0014](0014-notifications-and-reminders.md) §2 stays as it is: the notice
  goes to the previous address, without the new one and without a link.
- The `email-change` release flag can be turned on once §3 is built.
