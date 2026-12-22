# ADR-0028: An e-mail address change is one-way

- **Status:** Draft. Jens decided it on 2026-12-22 ("No link"); it is `Accepted` once he approves
  it (PROC-4).
- **Date:** 2026-12-22
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1 (the address is
  the identity and the recovery channel), §5 (unlinking an account), §6 (a recent sign-in), §7
  (managed accounts), §8 (recovery), §9 (guardians);
  [ADR-0012](0012-privacy-and-data-protection.md) §3 (what heads and guardians see), §5
  (retention); [ADR-0014](0014-notifications-and-reminders.md) §2 (the security e-mails);
  [ADR-0017](0017-security-baseline.md) §2 (the session guard), §5 (the link to a new address,
  clarification); [ADR-0018](0018-household-safety.md) §1, §2, §3, §4, §6, §8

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
  can, or use a device that is still signed in, confirming it's them if that sign-in is older than
  10 minutes ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6). Then, as
  [ADR-0018](0018-household-safety.md) §8 advises when someone else may have access: remove the
  passkeys and two-factor they don't recognise, change the password and sign out the other devices.
  Last, change the address back on the security page, which sends a link to their address like any
  change.
- Without any way to sign in, they come back as ADR-0010 §8 says for "lost everything", in each
  household where they aren't a head: a head invites them to their profile again, and they link a
  new account that keeps their household history. Nobody can invite them again to a household they
  head (ADR-0010 §5, ADR-0018 §4). What is left to them there is a report to the operator, who can
  suspend the account (ADR-0018 §8).

This records what the accepted ADRs already imply: ADR-0010 §1 and §8 and ADR-0018 §2 give the
previous address no power over the account. It supersedes nothing.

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
  change, and ADR-0010 turned down the identity checks a support desk would need.

## Consequences

- A member getting away keeps what a one-way change gives them: whoever reads the old mailbox learns
  only that the address changed.
- An owner whose session was taken over and who has no way left to sign in loses the account
  itself: its passkeys, devices and settings. Where they weren't a head, a head's new invitation
  gives them back their place and history in that household (ADR-0010 §8). Where they were a head,
  nobody can invite them again (ADR-0010 §5, ADR-0018 §4). The taken account keeps the head role
  and its guardianships, and nobody in the household can take them from it (ADR-0018 §4, §6).
  Another guardian can invite the owner's new account as a co-guardian (ADR-0010 §9), but the taken
  account stays a guardian. What is left is a report to the operator, who can suspend the account
  (ADR-0018 §8).
- Asking for the password or a passkey before every change, however recent the sign-in, would make
  a takeover harder. That would change ADR-0010 §6, and is not decided here.
- The security row of [ADR-0014](0014-notifications-and-reminders.md) §2 stays as it is: the notice
  goes to the previous address, without the new one and without a link.
- The `email-change` release flag can be turned on once this ADR is accepted.
