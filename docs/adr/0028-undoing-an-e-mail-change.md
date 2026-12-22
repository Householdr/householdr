# ADR-0028: Undoing an e-mail change from the previous address

- **Status:** Draft
- **Date:** 2026-12-22
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1 (the address is
  the identity and the recovery channel), §5 (links valid 7 days), §6 (changing it needs a recent
  sign-in), §8 (recovery); [ADR-0014](0014-notifications-and-reminders.md) §2 (the security
  e-mails); [ADR-0017](0017-security-baseline.md) §4 (token links), §5 (rate limits), §7 (logs);
  [ADR-0018](0018-household-safety.md) §1, §8 (protecting yourself alone, reporting misuse)

## Context

An adult signs in with their e-mail address, and resets a forgotten password through it
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, §8). The security page changes
the address once the sign-in is recent (§6). A link goes to the new address, and the change is made
once it is opened. The previous address is then told that the address was changed, without naming
the new one ([ADR-0014](0014-notifications-and-reminders.md) §2).

Someone holding a session under 10 minutes old, through a stolen fresh cookie or a phone left
unlocked right after signing in, can make that change to a mailbox they read. For an account with a
passkey, the owner still signs in with it and changes the address back. For an account with only a
password, the owner is locked out:

- signing in with the password needs the address, which is no longer theirs;
- a reset link goes to the new address;
- "lost everything" (§8) is the only way back: a head invites them to their profile again, and they
  link a new account.

The notice to the previous address can only say so. Nothing in the accepted ADRs lets the previous
address act, so the `email-change` flag stays off until this is decided.

## Decision

### 1. The notice carries a link that changes the address back

- The e-mail that tells the previous address of a change carries a one-time link to **change it
  back**. It works for **7 days**, as an invitation does
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §5), and only while the address
  is still the one it was changed to. A later change, or changing it back, ends it.
- The link is a token link like the others: random, stored only as a hash, and moved out of the
  address bar at once ([ADR-0017](0017-security-baseline.md) §4). Opening it changes nothing. One
  button on the page it opens changes the address back.
- If two-factor is on, changing it back also needs a TOTP or recovery code, as a password reset does
  (§8): a stolen mailbox alone is not enough.

### 2. Changing it back is a recovery

- The address becomes the previous one again, verified, since its mailbox just opened the link.
- Every session ends, and any link waiting to confirm another new address stops working.
- The restored address gets the "recovery used" e-mail. The address that was undone is told that
  the change was undone from the previous address, without naming it (ADR-0014 §2, the "e-mail
  address changed" row). A member who changed their address on purpose learns of it at once.
- The page then says every device was signed out, and links to *Forgot your password?* for an owner
  whose password was changed too.
- It is rate-limited like the other links ([ADR-0017](0017-security-baseline.md) §5), and its
  outcome is logged by account ID, without the addresses (§7).

## Alternatives considered

- **Name the new address in the notice**, so the owner knows where the account went. A member who
  changes their address to get away from someone who reads the old mailbox would hand them the new
  one ([ADR-0018](0018-household-safety.md) §1).
- **Let the previous address keep signing in with the password for a while.** It gives the owner a
  way back without a new link, but two addresses sign in to one account during that time. Every
  rule that reads "the account's address" (invitations, rate limits, resets) would need a second
  answer.
- **Rely on reporting misuse to us** ([ADR-0018](0018-household-safety.md) §8). The operator can
  suspend an account but can't tell its owner from whoever changed the address. Giving the account
  back would need the identity checks that ADR-0010 turned down for a support desk.
- **Do nothing beyond the notice.** It keeps the change one-way, which protects a member who moved
  away from a mailbox someone else reads. But it leaves a password-only owner with only the
  re-invitation of §8, and their sign-in methods and devices are lost.

## Consequences

- Adds a recovery path to [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §8, and a
  second e-mail to the "e-mail address changed" row of
  [ADR-0014](0014-notifications-and-reminders.md) §2.
- The previous address is kept for 7 days after a change, inside the link, as personal data of the
  account ([ADR-0012](0012-privacy-and-data-protection.md) §2). It is deleted with the link.
- **The previous mailbox keeps power for 7 days.** Before the change, whoever read it could already
  reset the password of an account without two-factor (§8); for a week after, they can also undo
  the change. That is the cost to a member who changes their address to get away from someone who
  reads the old one. Two-factor limits it, as it limits resets.
- The `email-change` release flag can be turned on once this is built.

## Open questions

- Should changing it back also need the account's password or a passkey? That protects a member
  who left a mailbox someone else reads, unless that person also knows the password. But it leaves
  out an owner whose password was changed along with the address.
- Is 7 days right? ADR-0017 §4 asks for short-lived token links. A reset link works 30 minutes,
  but an owner may only notice the notice days later. Shorter shrinks the window above; longer
  helps an owner who reads their old mail rarely.
