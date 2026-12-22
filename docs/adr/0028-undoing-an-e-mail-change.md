# ADR-0028: Undoing an e-mail change from the previous address

- **Status:** Draft
- **Date:** 2026-12-22
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1 (the address is
  the identity and the recovery channel), §2 (password rules, wait after wrong codes), §3 (two
  factors for heads and guardians), §5 (links valid 7 days), §6 (a recent sign-in), §7 (managed
  accounts), §8 (recovery), §9 (guardians);
  [ADR-0012](0012-privacy-and-data-protection.md) §1, §2, §3, §4, §5, §6 (minimisation, account
  data, what heads see, encryption, retention, the export);
  [ADR-0014](0014-notifications-and-reminders.md) §2 (the security e-mails), §7 (account e-mails and
  token links); [ADR-0017](0017-security-baseline.md) §4 (token links), §5 (rate limits), §7 (keys
  and logs); [ADR-0018](0018-household-safety.md) §1, §2, §3, §8
- **Supersedes:** in [ADR-0018](0018-household-safety.md) §2, that nobody else can change an
  adult's e-mail address, password, passkeys or two-factor settings, for one case: for 7 days after
  the address changes, whoever reads the previous address can change it back. That sets the address
  back, ends every session, removes the passkeys and two-factor set up in the window, and replaces
  the password (§1 and §2 below)

## Context

An adult signs in with their e-mail address, and resets a forgotten password through it
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, §8). The security page changes
the address within 10 minutes of the last sign-in or confirmation (ADR-0010 §6). A link goes to the
new address, and the change is made once it is opened. The previous address is then told
([ADR-0014](0014-notifications-and-reminders.md) §2).

Three kinds of people can read a previous address, and this ADR weighs all three:

- **The owner, locked out.** Someone holding such a session can change the address to a mailbox
  they read: through a stolen fresh cookie, a phone left unlocked right after signing in, or by
  confirming with a password they know. Within the same 10 minutes, before asking for the change or
  while its link waits, the session can also remove the owner's passkeys, add one of its own,
  change the password, turn two-factor on with its own authenticator, and sign out the owner's
  other devices (ADR-0010 §6). Notices of what it does after the change go to the new address.
  Signing in with the password then needs an address that is no longer the owner's, a reset link
  goes to the new address, and a passkey signs in only if it wasn't removed. "Lost everything"
  (ADR-0010 §8) is the only way back: a head invites them to their profile again, and they link a
  new account.
- **Someone the member is getting away from** ([ADR-0018](0018-household-safety.md) §1): a member
  changes their address because someone else reads the old mailbox. Today the change is one-way,
  which protects them.
- **Whoever gets the old mailbox next.** People give an address up when they leave a job, a school
  or a provider, or let a domain go. Its next reader gets whatever is sent to the previous address.

Nothing in the accepted ADRs lets the previous address act, so the `email-change` release flag stays
off until this is decided.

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
- **The window starts 24 hours before the change was asked for**, not when it was made, and lasts
  until the link is used or stops working. A session can set things up before asking, or while the
  link to the new address waits, so whatever it sets up in that time belongs to the window.
- **Two-factor counts only if it was set up before the window.** If TOTP is on when the address
  changes and was set up before the window, changing it back also needs a TOTP or recovery code
  from that set-up, as a reset does (ADR-0010 §8). The link keeps that set-up to check against, so
  turning TOTP off, or on with another authenticator, afterwards neither blocks nor weakens the
  change back. TOTP set up in the window, or off when the address changes, leaves the mailbox alone
  as the check, unless open question 1 decides otherwise.
- **What that costs.** A session that turns its own TOTP on just before asking doesn't lock out an
  owner who had none: that TOTP doesn't count, and changing it back removes it. In exchange, a
  member getting away has to turn two-factor on at least a day before changing the address. It
  isn't proof against a session held for longer: two-factor or a passkey it set up more than a day
  before asking counts as the owner's. The owner's address, still theirs then, is told of each at
  the time ([ADR-0014](0014-notifications-and-reminders.md) §2). The other answer, reading the state
  when the change was asked for, is under Alternatives.
- **The security page says so** by the field for a new address: for 7 days the previous address can
  change it back. A member who doesn't want that should first turn two-factor on, at least a day
  ahead, with new recovery codes, choose a new password, and remove passkeys from devices others
  use.
- **A later change doesn't end the link.** Whoever made the change holds the new mailbox, so if a
  second change (A → B → C) ended the first link, they could switch it off at once. Each change
  sends its own notice and link. A newer link, to any address, doesn't replace one that still
  works. Any link that still works changes the address back to what it was before the first of
  those changes (A), with the window and the check of that first change, and every address it had
  since (B, C) is told it was undone.
- **The address a working link would restore stays reserved** for the account. Sign-up and other
  accounts' changes treat it as an address that has an account, and send nothing (ADR-0010 §1,
  clarification). Nobody can take it before the owner can change back to it.
- The link is a token link like the others ([ADR-0017](0017-security-baseline.md) §4,
  clarifications): random, stored only as a hash, its token moved into a cookie and out of the
  address bar at once, and its pages send `Referrer-Policy: same-origin`. Opening it changes
  nothing.
- **The per-address e-mail limit never holds the notice back**
  ([ADR-0017](0017-security-baseline.md) §5, clarification). It goes out only when a verified
  account's address really changes, so it can't be used to mail a stranger, and security e-mails
  always reach the person ([ADR-0014](0014-notifications-and-reminders.md) §2). Wrong TOTP or
  recovery codes on the page count towards the account's two-factor failures as at sign-in
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2, clarification).

### 2. Changing it back is a recovery, and nothing deleted comes back

- The address becomes the one from before the first change, verified, since its mailbox just opened
  the link.
- **Every session ends.** Every token link sent to an address that was undone stops working
  (password resets, passkey recovery, links to confirm another new address), and account e-mails
  with a token link still waiting to go to one are dropped
  ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification).
- **Passkeys and two-factor set up in the window are removed.** Nothing removed in the window comes
  back: a passkey on a lost phone, recovery codes that leaked, or an authenticator someone else has
  stay gone.
- **The page then works as a password reset**
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §8): the person chooses a new
  password under the rules of ADR-0010 §2, and sets up two factors again where ADR-0010 §3 requires
  them and none are left. As in onboarding, it doesn't finish until the account meets that rule. No
  reset e-mail is needed.
- The restored address gets the "recovery used" e-mail. Each address that was undone is told so,
  without naming the restored one.
- The page then says that every device was signed out, lists what was removed, and gives the advice
  of [ADR-0018](0018-household-safety.md) §8.
- The outcome is logged by account ID, without the addresses
  ([ADR-0017](0017-security-baseline.md) §7).

### 3. What the link keeps, and for how long

- Each link keeps, with its hashed token: the address it would restore, when its window started,
  and, where two-factor counts (§1 above), a copy of that TOTP set-up to check a code against: its
  secret encrypted and its recovery codes hashed, as on the account
  ([ADR-0012](0012-privacy-and-data-protection.md) §4). Rotating the TOTP key
  ([ADR-0017](0017-security-baseline.md) §7) re-encrypts these copies too. Nothing else is kept.
- All of it is personal data of the account ([ADR-0012](0012-privacy-and-data-protection.md) §2),
  kept only while it can be used (ADR-0012 §1, §5): it is deleted the moment the link is used, ends
  because another link was used, or expires, and with the account.
- While a link works, *Download my data* lists it (ADR-0012 §6): when the address changed, and the
  address it would change back to, without anything secret. The person downloading already knew
  that address.

## Alternatives considered

- **Read two-factor as it was when the change was asked for**, with no 24-hour window. A member
  getting away could turn two-factor on just before changing the address. But a session that turns
  its own TOTP on first makes the change back ask for a code the owner never had: a password-only
  owner is then locked out, as with no link at all. That lock-out exists today without any address
  change, through a reset (ADR-0010 §6, §8), and would stay a question of its own.
- **Restore the sign-in methods as they were before the change**, instead of removing what the
  window added and asking for a new password. It saves the owner registering passkeys and two-factor
  again. But it brings back secrets the member may have retired on purpose: a password the reader
  knows, a passkey on their device, recovery codes they hold. Whoever confirmed with the old
  password could sign in with it again before the owner replaced it. And it means keeping a second
  copy of every sign-in method for the window, a passkey with its ID, counter and name.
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
  re-invitation of ADR-0010 §8, and their sign-in methods and devices are lost.

## Consequences

- **[ADR-0018](0018-household-safety.md) §2 is superseded in part**: its row "change their own
  sign-in methods" gets a 7-day exception. Whoever changes the address back also ends the member's
  sessions, removes the passkeys and two-factor they set up in the window, and replaces their
  password. Accepting this ADR means accepting that knowingly. On acceptance, ADR-0018's status
  line and its index row say "superseded in part by 0028", as ADR-0009's do.
- **The cost falls on a member getting away, and on anyone who gave an address up.** For 7 days the
  previous mailbox's reader can change the address back, set a new password on the page, and hold
  the account at once. That gives them every household the member is in, with its members, its plans
  and the days they are away; the account's security records of the last 90 days, with each
  sign-in's approximate location, which only the account owner sees
  ([ADR-0018](0018-household-safety.md) §3); and any powers of a head or guardian, over children's
  accounts too (ADR-0010 §9). For a member getting away, those records show where they signed in
  from since the change. Open question 4 asks what to do about them.
- What the member added in the window goes, and what they removed stays removed. TOTP set up a day
  before the change was asked for stops this, as it stops resets. An account that has only a
  password or only passkeys, or a head or guardian who meets ADR-0010 §3 with a passkey alone, is
  changed back with the mailbox alone, unless open question 1 says otherwise.
- **The owner's own factors go too.** Changing it back removes every passkey and two-factor set-up
  added in the window, whoever added it: an owner who changes it back themselves sets up again what
  they added since.
- **The owner of a hijacked account** registers again any passkey the session removed, and sets
  two-factor up again if it was replaced.
- Adds a recovery path to [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §8, and
  keeps the address a working link would restore reserved for up to 7 days (§1 above).
- In the security row of [ADR-0014](0014-notifications-and-reminders.md) §2, the notice to the
  previous address gains the link and leaves out the new address. The one new e-mail says a change
  was undone. It goes to addresses that are no longer the account's, though the row's "To" column
  says "Account owner". The link is an exception to ADR-0014 §7's clarification that a newer link
  replaces an older one.
- Adds what the links keep to the account's data, its retention and its export
  ([ADR-0012](0012-privacy-and-data-protection.md) §2, §5, §6): for at most 7 days after a change,
  the address to restore and, where two-factor counts, a copy of its set-up.
- The `email-change` release flag can be turned on once this is built.

## Open questions

- **Should changing it back need a factor from before the window even where TOTP doesn't count?**
  A passkey from before the window is safe to ask for. So is the password, if it wasn't set in the
  window: the link would keep its hash only to check it. The owner knows it, a stolen cookie or an
  unlocked phone doesn't give it, and a reader of the old mailbox who doesn't know it is stopped. It
  fails only when that reader knows it too, which a member getting away covers by changing the
  password first. Its cost is that an owner who forgot their password has no way back. So an
  account with a password alone has three answers: the mailbox alone (this draft), the password
  from before the window, or no way back.
- **Are 7 days and 24 hours right?** ADR-0017 §4 asks for short-lived token links, and a reset link
  works 30 minutes, but an owner may notice the notice only days later. A shorter link shrinks the
  member's exposure; a longer one helps an owner who reads their old mail rarely. A longer start to
  the window asks a member getting away to plan further ahead; a shorter one lets a session that
  waits that long set up a factor that counts.
- **What happens to the security records on a change back?** Changing it back hands the reader the
  sign-ins of the last 90 days with their approximate locations (Consequences). Either changing it
  back removes or hides the records made since the window started, or this ADR accepts that and also
  supersedes ADR-0018 §3 in part. This draft chooses neither.
- **Choices this draft makes, for Jens to confirm or change:** the window starts 24 hours before
  the change was asked for (§1 above); a later change doesn't end a link (§1 above); the address to
  restore stays reserved (§1 above); changing it back removes what the window added and asks for a
  new password, rather than restoring the sign-in methods (§2 above).
