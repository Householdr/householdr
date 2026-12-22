# ADR-0028: Undoing an e-mail change from the previous address

- **Status:** Draft
- **Date:** 2026-12-22
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1 (the address is
  the identity and the recovery channel), §2 (wait after wrong codes), §3, §5 (links valid 7 days),
  §6 (a recent sign-in), §7 (managed accounts), §8 (recovery);
  [ADR-0012](0012-privacy-and-data-protection.md) §2, §3, §5, §6 (account data, what heads see,
  retention, the export); [ADR-0014](0014-notifications-and-reminders.md) §2 (the security
  e-mails), §7 (account e-mails and token links); [ADR-0017](0017-security-baseline.md) §4 (token
  links), §5 (rate limits), §7 (logs); [ADR-0018](0018-household-safety.md) §1, §2, §3, §8
- **Supersedes:** in [ADR-0018](0018-household-safety.md) §2, that nobody can undo a change of your
  own sign-in methods, for one case: for 7 days after the e-mail address changes, whoever reads the
  previous address can change it back (§1 below)

## Context

An adult signs in with their e-mail address, and resets a forgotten password through it
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, §8). The security page changes
the address within 10 minutes of the last sign-in or confirmation (§6). A link goes to the new
address, and the change is made once it is opened. The previous address is then told
([ADR-0014](0014-notifications-and-reminders.md) §2).

Someone holding such a session can make that change to a mailbox they read: through a stolen fresh
cookie, a phone left unlocked right after signing in, or by confirming with a password they know.
In the same window the session can also remove the owner's passkeys, add one of its own, change the
password, turn two-factor on or off, and sign out the owner's other devices (§6). Notices of what
it does after the address change go to the new address. The owner is then locked out:

- signing in with the password needs the address, which is no longer theirs;
- a reset link goes to the new address;
- a passkey signs in only if it wasn't removed;
- "lost everything" (§8) is the only way back: a head invites them to their profile again, and they
  link a new account.

The opposite case matters as much ([ADR-0018](0018-household-safety.md) §1): a member changes their
address to get away from someone who reads the old mailbox. Today the change is one-way, which
protects them. Nothing in the accepted ADRs lets the previous address act, so the `email-change`
release flag stays off until this is decided.

## Decision

### 1. The notice carries a link that changes the address back

- When the address changes from a verified one that receives mail, the previous address is told.
  The address a managed account replaces when a child takes it over is never mailed (ADR-0010 §7,
  clarification), so it gets nothing.
- **The notice never names the new address**, and neither does any page the link opens. A member
  getting away from someone who reads the old mailbox would otherwise hand them the new one. Heads
  see the addresses of their own household's members
  ([ADR-0012](0012-privacy-and-data-protection.md) §3), so this protects the member only from a
  reader who isn't a head of a household they share.
- The notice carries a one-time link to **change it back**. It works for **7 days** from when the
  worker sends it ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification), like an
  invitation ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §5).
- **A later change doesn't end it.** Whoever made the change holds the new mailbox, so if a second
  change (A → B → C) ended the first link, they could switch it off at once. Each change sends its
  own notice and link. A newer link, to any address, doesn't replace one that still works. Any link
  that still works changes the address back to what it was before the first of those changes (A),
  and every address it had since (B, C) is told it was undone.
- **Two-factor counts as it was before the change.** If TOTP was on then, changing it back also
  needs a TOTP or recovery code from before the change, as a reset does (ADR-0010 §8). The link
  records that state, so turning TOTP on or off after the change neither blocks nor weakens it. A
  member getting away must therefore turn two-factor on before changing the address. The security
  page says so by the field for a new address: the previous address can change it back for 7 days,
  and with two-factor on it also needs a code.
- **The previous address stays reserved** for the account while a link to it works. Sign-up and
  other accounts' changes treat it as an address that has an account, and send nothing
  (ADR-0010 §1, clarification). Nobody can take it before the owner can change back to it.
- The link is a token link like the others ([ADR-0017](0017-security-baseline.md) §4,
  clarifications): random, stored only as a hash, its token moved into a cookie and out of the
  address bar at once, and its pages send `Referrer-Policy: same-origin`. Opening it changes
  nothing. One button on the page it opens changes the address back.
- **The per-address e-mail limit never holds the notice back**
  ([ADR-0017](0017-security-baseline.md) §5, clarification). It goes out only when a verified
  account's address really changes, so it can't be used to mail a stranger, and security e-mails
  always reach the person (ADR-0014 §2). Wrong TOTP or recovery codes on the page count towards the
  account's two-factor failures as at sign-in (ADR-0010 §2, clarification).

### 2. Changing it back is a recovery

- The address becomes the one from before the first change, verified, since its mailbox just opened
  the link.
- **The sign-in methods go back to how they were before the change.** Passkeys added since are
  removed, and passkeys removed since come back. The password and the TOTP set-up are the ones
  from before, and recovery codes come back without any used since. A head or guardian who met
  ADR-0010 §3 before the change meets it again. Turning two-factor off, or only removing what was
  added, could leave such an account below the rule, or with a password someone else knows and
  no second factor.
- **Every session ends**, and every token link sent since the change stops working: password
  resets, passkey recovery, and links to confirm another new address.
- The restored address gets the "recovery used" e-mail. Each address that was undone is told so,
  without naming the restored one, under the same security row (ADR-0014 §2).
- The page then says that every device was signed out and the sign-in methods are as they were
  before the change, and gives the advice of [ADR-0018](0018-household-safety.md) §8: change the
  password if someone else may know it, and check passkeys and two-factor.
- The outcome is logged by account ID, without the addresses
  ([ADR-0017](0017-security-baseline.md) §7).

### 3. What the link keeps

- Each link keeps, stored with its hashed token: the previous address, and a copy of the sign-in
  methods as they were before the change. That copy is the password's hash, the passkeys' public
  keys, and the TOTP set-up and recovery codes encrypted or hashed as they are on the account
  ([ADR-0017](0017-security-baseline.md) §7). All of it is personal data of the account
  ([ADR-0012](0012-privacy-and-data-protection.md) §2). It goes when the link is used, when it ends
  because another link was used, and otherwise 7 days after it expires, with the other expired
  links (§5). Deleting the account deletes it.
- While a link works, *Download my data* lists it: when the address changed, and the address it
  would change back to (§6), without anything secret. The person downloading already knew that
  address.

## Alternatives considered

- **Name the new address in the notice**, so the owner knows where the account went. A member who
  changes their address to get away from someone who reads the old mailbox would hand them the new
  one ([ADR-0018](0018-household-safety.md) §1).
- **Always confirm identity before an e-mail change**, however recent the sign-in: the password and
  TOTP, or a passkey. It stops a stolen fresh cookie and a phone left unlocked at no cost to a
  member getting away, and changes one action of ADR-0010 §6. It doesn't stop someone who knows the
  password, so it doesn't replace the link. Combined with it, the link is needed less often, which
  could justify a shorter window.
- **No address change while a link works.** It closes the second-change gap more simply. But a
  member who just got away couldn't move on from a new address they find is also read, for 7 days.
- **End the window once the new address confirms.** The new mailbox is exactly what the person
  making the change holds, and it has already confirmed.
- **A household-safety opt-out** at the change. It would be ticked from a session, and whoever made
  the change has a session too.
- **Let the previous address keep signing in with the password for a while.** It gives the owner a
  way back without a new link, but two addresses sign in to one account during that time. Every
  rule that reads "the account's address" (invitations, rate limits, resets) would need a second
  answer.
- **Rely on reporting misuse to us** ([ADR-0018](0018-household-safety.md) §8). The operator can
  suspend an account but can't tell its owner from whoever changed the address. Giving the account
  back would need the identity checks that ADR-0010 turned down for a support desk.
- **Do nothing beyond the notice.** It keeps the change one-way, which protects a member who moved
  away from a mailbox someone else reads. But it leaves a locked-out owner with only the
  re-invitation of §8, and their sign-in methods and devices are lost.

## Consequences

- **[ADR-0018](0018-household-safety.md) §2 is superseded in part**: its row "change their own
  sign-in methods" gets a 7-day exception for the e-mail address. Accepting this ADR means accepting
  that knowingly.
- **The cost falls on the member getting away.** For 7 days the previous mailbox can change the
  address back. Then it can reset the password, and hold the account: every household the member is
  in, its plans and the days they are away ([ADR-0018](0018-household-safety.md) §3), at the moment
  they think they have got away. Two-factor from before the change limits it, as it limits resets.
  But that means TOTP: an account that has only passkeys, or a head or guardian who meets
  ADR-0010 §3 with a passkey alone, is changed back with the mailbox alone, unless open question 1
  says otherwise.
- Adds a recovery path to [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §8, and
  keeps a previous address reserved for 7 days (§1).
- Adds two e-mails under the security row of [ADR-0014](0014-notifications-and-reminders.md) §2:
  the link in the notice, and the notice that a change was undone. The link is an exception to §7's
  clarification that a newer link replaces an older one.
- Adds what the links keep to the account's data, its retention and its export
  ([ADR-0012](0012-privacy-and-data-protection.md) §2, §5, §6): for 7 days after a change, a second
  copy of the account's sign-in methods, protected as the first.
- The `email-change` release flag can be turned on once this is built.

## Open questions

- **Should changing it back need a factor the account had before the change**: a TOTP or recovery
  code, or a passkey? Then only an account with a password alone is changed back with the mailbox
  alone, and a member getting away knows to add a factor first. A password can't serve as that
  factor: it can be changed without the current one (ADR-0010 §6), and whoever knows it can confirm
  again at any time. So an account with a password alone may have no factor from before the change,
  and the answer for it is either the mailbox alone, as above, or no way to change it back.
- **Is 7 days right?** ADR-0017 §4 asks for short-lived token links, and a reset link works 30
  minutes, but an owner may notice the notice only days later. Shorter shrinks the window above;
  longer helps an owner who reads their old mail rarely.
- **Choices this draft makes, for Jens to confirm or change:** a later change doesn't end a link
  (§1); two-factor counts as it was before the change (§1); the previous address stays reserved
  (§1); and the sign-in methods go back to how they were before the change, rather than only
  losing what was added (§2).
