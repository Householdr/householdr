# ADR-0010: Identity, invitations and children's accounts

- **Status:** Accepted; in §6, that a sign-in in the last 10 minutes is enough to change the e-mail
  address, password, passkeys or two-factor settings is superseded by
  [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3; in §9, for a child's profile
  without an account, that leaving a household changes nothing for a guardian is superseded by
  [ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md); in §2, that recovery codes come
  with two-factor only, in §5, that only heads invite and that a person invited again takes over the
  burdens, in §8, that a recovery code works only after the e-mail link, that a new invitation
  closes the old account and, where the link undoes a recovery, that the other passkeys and the
  password stay, and in §3 and §4, for 7 days after a recovery with a code, what can be done at
  once, are superseded by [ADR-0030](0030-recovery-codes-for-every-account.md); in §10, that a
  guardian alone can delete a managed account is superseded by
  [ADR-0033](0033-ending-a-childs-managed-account.md), and (clarification of 2026-12-22) that
  leaving or deleting an account sends other members nothing, when it closes the household, by
  [ADR-0035](0035-members-are-told-when-their-household-closes.md); in §3 (clarification of
  2026-10-09), that a passkey is enough for a head or guardian who also has a password, in §6, that
  a session in use never ends, and in §8, that the e-mail link alone is enough for an account with a
  passkey, by [ADR-0037](0037-a-weaker-way-in-never-opens-a-stronger-one.md); in §9, that whoever
  adds a child's profile consents to the child using the service is superseded by
  [ADR-0039](0039-what-our-policies-promise.md) §2; in §7, for a child under 18, that taking
  the account over takes effect at once is superseded by
  [ADR-0043](0043-taking-an-account-over-takes-7-days.md), and from 18 by
  [ADR-0044](0044-taking-an-account-over-takes-7-days-from-18-too.md); in §7, that only a head acts
  for a profile without an account is superseded, for answering a swap, by
  [ADR-0047](0047-a-guardian-answers-a-swap-for-their-child.md) §1; in §6 (clarification of
  2026-12-25), that every page ends with a button to sign out is superseded by
  [ADR-0048](0048-the-look-of-the-app.md) §2; in §3 (clarification of 2026-12-23), that a head is
  proposed on the household's page, and in §7 (clarification of 2026-12-25), where a child finds who
  is on the device, are superseded by [ADR-0049](0049-one-place-for-each-kind-of-link.md) §6 and
  §8 (2026-12-29)
- **Date:** 2026-10-04
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md) (roles, children),
  [ADR-0005](0005-membership-and-availability.md) (accounts and memberships),
  [ADR-0007](0007-onboarding.md) (profiles before accounts), [ADR-0008](0008-tech-stack.md) §8
  (authentication stack)

## Context

Earlier ADRs settled the shape of identity without its rules:

- An **account** is a person; a **member** is that account's membership of one household. One account
  can belong to several households, such as a child of separated parents
  ([ADR-0005](0005-membership-and-availability.md) §1).
- A head can create **member profiles without an account**, which are linked to an account later by
  accepting an invitation; young children may never need an account
  ([ADR-0007](0007-onboarding.md) §1).
- Members sign in with a **password or a passkey**; **two-factor authentication is recommended**, not
  forced. Better Auth implements it, with all data in our own database
  ([ADR-0008](0008-tech-stack.md) §8).

This ADR decides how people sign up and sign in, how invitations work, how accounts are recovered, and
how children get access, including parental consent under the GDPR.

Children usually have no e-mail address and no password manager, so getting them in has to be close to
effortless, without weakening security for anyone. The same mechanism should make it easier for
adults to get started too.

The GDPR (article 8) lets each EU country set the age below which a child cannot consent to an online
service on their own: **13 in Belgium, 15 in France, 16 in the Netherlands** and in countries that
set no lower age. Below that age, a person with parental responsibility has to consent.

## Decision

### 1. Accounts

- An adult account is identified by its **e-mail address**, which is unique and must be **verified**
  before the account can join a household. E-mail is also the channel for invitations and recovery.
- The account holds what belongs to the person, not to a household: name, culture
  ([ADR-0008](0008-tech-stack.md) §6), sign-in methods and sessions; a birth date only for children
  ([ADR-0012](0012-privacy-and-data-protection.md) §2). Everything about
  chores (role, share, balance, burdens) belongs to a membership.
- **There are only two ways in**, and both are age-checked:
  - **Creating a household** requires confirming "I am 18 or older". Heads are adults (§7), and no
    birth date is stored for adults ([ADR-0012](0012-privacy-and-data-protection.md) §2), so a
    declaration is the proportionate check.
  - **Accepting an invitation** (§5): the head has already set the profile's role, and for a child
    the birth date. An invitation for a child is only possible from the consent age (§9); below it,
    the child gets a managed account (§7).

  A sign-up that does neither creates nothing, so a child below the consent age has no path to an
  account of their own, and a teenager can't create a household.
- **Sign-up is passkey-first**: where the device supports it, the first sign-in method offered is a
  passkey (one fingerprint or face scan, nothing to remember); a password is the alternative.

> **Clarification (2026-10-08):** sign-up starts by **verifying the e-mail address** with a link
> that works once. Only then are a passkey or password set, and the account is created together with
> the household it creates or the membership it accepts; until then, nothing is stored but the
> pending verification ([ADR-0012](0012-privacy-and-data-protection.md) §5, clarification).

> **Clarification (2026-10-08):** the sign-up page answers the same whatever address is typed (§2).
> An address that already has an account gets **no e-mail**. Any other address gets the link, which
> works for **30 minutes** and is used up when the account is created, so the first step of
> onboarding is filled in within that time too ([ADR-0007](0007-onboarding.md) §2). After that, the
> person asks for a new link.

> **Clarification (2026-10-08):** in a household, a member is shown by their **profile's name**,
> which linking an account doesn't change; the person can correct it there
> ([ADR-0012](0012-privacy-and-data-protection.md) §6). The account's name is shown on the person's
> own pages, and to the heads, who see who accepted an invitation (§5). A child's **birth date** is
> the account's once they have one: a profile linked to it uses the account's date instead of its
> own, so every household has the same consent age and 18th birthday, and the guardians keep it
> ([ADR-0012](0012-privacy-and-data-protection.md) §6, clarification).

> **Clarification (2026-10-09):** someone who creates their account by **accepting an invitation**
> accepts the instance's **terms** too, as the founding head does in onboarding step 1, and the
> version and when are kept on the account in the same way
> ([ADR-0007](0007-onboarding.md) §2, clarification). An instance without a link to terms asks
> nothing.

> **Clarification (2026-12-23):** an account that keeps a **birth date** is a child's, so it can't
> **start a household**, also once the child has taken it over and its address is verified (§7). The
> birth date goes when they turn 18, and from then on they can.

> **Clarification (2026-12-24):** a managed account is linked only to a profile with the **same birth
> date** (§9). If they differ, one is corrected first.

### 2. Signing in

| Method | Rules |
|---|---|
| **Passkey** | Any number per account, each named after its device. An account can have passkeys and no password at all. |
| **Password** | At least 12 characters, no composition rules (no forced digits or symbols). Checked when set against Have I Been Pwned's breached-password list: only the first 5 characters of the password's SHA-1 hash are sent, never the password and never whose it is. Stored with a modern slow hash. |
| **Two-factor (TOTP)** | Authenticator app plus ten single-use recovery codes. Asked for after a password sign-in. A passkey sign-in never asks for it, since a passkey is already two factors. Recommended to every adult; **required for heads** (§3). |
| **Device sign-in** | A new device signs in by being approved from a device that is already signed in (§4). |

> **Clarification (2026-10-08):** when Have I Been Pwned can't be reached, a password that meets the
> length rule is accepted, and the missed check is logged without the account or anything about the
> password. An outage never blocks signing up or a reset.

> **Clarification (2026-12-25):** before that, a new password is checked against a short list of the
> most used passwords of at least 12 characters, which comes with the app. Capitals make no
> difference. The list works without a connection, also on an instance that turned Have I Been Pwned
> off, and it doesn't replace it. A password on it is refused with the same message.

> **Clarification (2026-12-23):** a passkey is two factors because the device also checks who holds
> it, with a fingerprint, a face, a PIN or its screen lock. So a passkey always verifies the person:
> when it is added, at sign-up, at sign-in and as a factor
> ([ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3). An authenticator that can't,
> such as a security key without a PIN, isn't accepted.

- Error messages never reveal whether an e-mail address has an account ("e-mail or password is
  incorrect"; "if an account exists, we've sent a link").
- Repeated failures slow down sign-in for that account and that address, with growing delays rather
  than a hard lock-out that an attacker could use to lock someone out.

  > **Clarification (2026-10-08):** failures are counted three ways
  > ([ADR-0017](0017-security-baseline.md) §5, clarification). After the free failures, each
  > further one makes the next attempt wait: 1 second, then twice as long each time, up to a limit.
  >
  > | Failures counted by | Free | Longest wait |
  > |---|---|---|
  > | The e-mail address typed, whether or not it has an account | 5 | 1 minute |
  > | The IP address the attempt comes from | 20 | 15 minutes |
  > | The account, for a wrong two-factor or recovery code | 5 | 15 minutes |
  >
  > An attempt during a wait is turned away unchecked, saying when to try again, and isn't counted.
  > A count is forgotten 24 hours after its last failure. Signing in or resetting the password
  > clears the counts of that e-mail address and account, never the IP address's. The e-mail
  > address's wait stays short because anyone can make it grow; passkeys, device sign-in and the
  > links we e-mail are never slowed down, so the person whose account it is always has a way in.
- The member is e-mailed when a new device signs in, and when their password, e-mail address,
  passkeys or two-factor settings change.

  > **Clarification (2026-12-23):** a **new device**, for signing in with a password or a passkey, is
  > a browser that hasn't signed in to that account before. It is recognised by a cookie of its own
  > ([ADR-0012](0012-privacy-and-data-protection.md) §1 and §2, clarifications), used for nothing
  > else, so clearing cookies or a private window makes it new again. Recovering the account (§8)
  > makes every browser new again but the one that did it. Creating the account sends no
  > such e-mail, nor does a sign-in another security e-mail already told about: an approved device
  > (§4), or the browser that just recovered the account (§8). The e-mail names no location.

> **Clarification (2026-12-28):** someone who opens a page of a household or of their account while
> signed out, such as the plan from an e-mail's link, goes on to that page once signed in, whichever
> way they sign in. The page itself then decides whether they may see it, as always.
>
> - The sign-in page's address names the page by its path only, and only a path of those pages is
>   followed. No address can lead to another site.
> - A page whose link holds a secret isn't among them, so a token never ends up in another address or
>   a log ([ADR-0017](0017-security-baseline.md) §4). An invitation (§5) and a device to approve (§4)
>   keep their own way back, by name.
> - What a form sent while signed out is gone, so that leads to the start page, as does signing in
>   after a reset link from an e-mail (§8), which doesn't carry the page.

### 3. Heads and guardians must use two factors

Heads manage children's data and remove members, and guardians approve children's devices (§7, §9),
so a head's or a guardian's account must never depend on a password alone:

- Their account has **at least one passkey, or a password with TOTP**. One with a password must have
  TOTP on; one without a password needs nothing more.
- **Creating a household** includes securing the account this way, as part of onboarding step 1
  ([ADR-0007](0007-onboarding.md) §2). With a passkey it is one tap.
- **Promoting a member to head**: any head can propose another adult member with an account. It takes
  effect once that adult accepts and their account meets the rule; until then the promotion waits,
  and they are asked to set it up. A successor named by a leaving head can decline in the same way
  ([ADR-0018](0018-household-safety.md) §2).
- **Becoming a guardian** (§9) waits for the same rule.
- A head or guardian who removes their last passkey or turns off TOTP while they still have a
  password is refused, with the reason.

> **Clarification (2026-10-09):** the rule is met by **either** of the two: a passkey, or a password
> with TOTP on. A head or guardian with a passkey may turn TOTP off while they keep a password; one
> without a passkey may not. Removing a passkey or turning TOTP off is refused only when what is
> left meets neither.

> **Clarification (2026-10-14):** a successor named by the household's **last** head takes the role
> the moment that head leaves, since leaving waits for no one, and declines it afterwards if they
> don't want it ([ADR-0018](0018-household-safety.md) §2, clarification). Every other promotion
> waits for the adult to accept, as above.

> **Clarification (2026-12-23):** proposing, accepting and declining happen on the household's page,
> and only the heads and the adult who is asked see a proposal. Any head can withdraw one, it lapses
> when either of the two leaves or changes role, and declining it tells nobody.

### 4. Device sign-in

A new device gets signed in by approval from a device that already is, in the style of the OAuth
device authorisation flow (RFC 8628) used to sign in TVs:

1. On the **new device**, the member taps *sign in with another device* (or a child's device shows
   *ask a parent*). It shows a **QR code** and a short code, valid for **10 minutes**.
2. On a **signed-in device**, the approver scans the QR code with the app's scanner or any camera app
   (the QR is a link), or types the short code.
3. The approver sees what is asking (device type, browser, approximate location, time) and **chooses
   the account** to sign in: their own, or, for a guardian, one of their children (§7).
4. The approval needs a **recent sign-in** on the approving device (§6), so a phone left unlocked on
   the table isn't enough after the first 10 minutes.
5. The new device, which has been waiting, receives its session. The secret never travels through
   the QR code: the session goes only to the device that asked.

Rules:

- A code works **once**, and each approval is recorded (who approved which device for which account,
  when). Every signed-in device of the account is listed on its security page and can be signed out.
- After signing in this way, the new device offers to **create a passkey**, so the next sign-in, if the
  session ever ends, needs no second device.
- Used by **adults**: signing in on a laptop from a phone, or on a new phone from a tablet, without
  typing a password. Used by **children**: the only way a managed account (§7) signs in for the first
  time.

> **Clarification (2026-12-23):** device sign-in starts for adults, and for children once managed
> accounts exist (§7).
>
> - **What the approver sees** is the kind of device, the browser, the time, the short code to compare
>   with the one on the new device, and whether both devices are on the same network
>   ([ADR-0017](0017-security-baseline.md) §5, clarification), in words that don't call it proof: a
>   phone on mobile data differs too. The **approximate location** isn't shown yet: it needs a source
>   of its own.
> - **Scanning** is done with any camera app, or the short code is typed. The app has no scanner of its
>   own yet. The code is 8 characters, without ones that look alike.
> - Opening the link approves nothing: the approver always confirms on the page.
> - The **new device** names the account it is signed in to, with a direct way to sign out if it isn't
>   the person's own.
> - Its session **doesn't count as a recent sign-in** (§6): a sensitive action on it asks to confirm
>   identity first.
> - The account's holder is **e-mailed after every approval** (§2). Who is told for a managed account,
>   which has no mailbox, comes with managed accounts (§7).
> - Requests and typed codes have **limits** ([ADR-0017](0017-security-baseline.md) §5,
>   clarification), an exception to §2, which never slows device sign-in down. Signing in with a
>   passkey or a link we e-mail stays as it is.
> - An approval the new device hasn't collected **lapses** when the session that gave it ends, and at a
>   password reset or a recovery (§8).

> **Clarification (2026-12-23):** the approver isn't told whether both devices are on the same
> network. Comparing the code does the work. This replaces that part of the clarification above, and
> what [ADR-0017](0017-security-baseline.md) §5 says of it. An approval the new device hasn't collected
> also lapses when the approver signs out all other devices (§6).

> **Clarification (2026-12-24):** for a **child's device**:
>
> - The approver chooses who the device is for. **Nobody is chosen beforehand** for someone with
>   children to choose from, so a child never gets their guardian's account by mistake.
> - A device that **asked for a parent** (*ask a parent*) is known as a child's. It never signs in to
>   the approver's own account: only a guardian approves it, for their child.
> - The approval also lapses when the approver is **no longer the child's guardian** by the time the
>   device collects its session, or no longer has two factors.
> - The new device shows the **child's name**, to check that the right child is signed in.

### 5. Invitations

An invitation links a **member profile** to an account:

1. A head opens a profile ([ADR-0007](0007-onboarding.md) §1), or creates a new one, and chooses
   *invite*. The role is set on the profile, not in the invitation.
2. The app makes an **invitation link** containing a random single-use token, also shown as a **QR
   code** for when both people are in the same room. The head shares the link with the platform share
   sheet (Web Share), copies it, or has it e-mailed from the app.
3. The person opens the link or scans the code, signs in or signs up (passkey-first, §1), and the
   profile is linked to their account. An account that already belongs to another household simply
   gains a second membership.

Rules:

- A link **expires after 7 days** and works **once**. A head can revoke it or make a new one at any
  time; making a new one revokes the old one.
- The link is not tied to an e-mail address, because heads often don't know or don't want to type one,
  and people sign up with the address they use. Whoever holds the link can accept it, so the head sees
  who accepted (name and e-mail) and can **unlink** an account from a profile if the wrong person did.
  The profile and its history stay; only the link to the account goes. Unlinking needs a fresh
  sign-in (§6), is shown in the activity log ([ADR-0018](0018-household-safety.md) §5), and e-mails
  the person at the account's address. A head can't unlink another head's account (ADR-0018 §4).
- An account can be linked to at most one profile per household.
- A profile with history keeps it when linked: the person takes over their own balance and burdens.
- Invitations are for adults and for children taking over their own account (§7). A child below the
  consent age gets a managed account instead (§7).

> **Clarification (2026-12-23):** **unlinking** and **inviting again** (§8) are on one page, for heads.
> Unlinking works at once. After inviting again, the old account stays linked until another account
> accepts, and the activity log then names the head who made the invitation. Either way the new account
> starts fresh ([ADR-0030](0030-recovery-codes-for-every-account.md) §3), and the old one no longer sees
> the household, nor has it in *Download my data*, as it may be the wrong person's. Someone whose own
> profile it was can get their data ([ADR-0018](0018-household-safety.md) §2) from whoever runs the
> instance: the e-mail says so, with the contact for reports where there is one. Like removing a member,
> it is in the activity log once the household has started.

> **Clarification (2026-12-24):** a **child** is invited from the consent age (§9), by a head as for an
> adult, and makes an account of their own: with their own address, consent and acceptance of the terms.
> It gets the profile's birth date, and isn't managed (§7).
>
> - The age is **checked again when the child accepts**, by the birth date and the country of that
>   moment. For a child who is too young by then, the link no longer works.
> - An **adult's account** can't accept a child's invitation, nor a child's account an adult's. A child
>   who already has an account of their own can, if its birth date is the profile's. Otherwise the page
>   asks them to have a head check it, without showing either date.
> - A child whose account is their own can be **invited again** (§8). For a managed account, a guardian
>   approves a device again.

### 6. Sessions

- Server-side sessions in a secure, `HttpOnly`, `SameSite=Lax` cookie, valid for **30 days** and
  extended while used, so a member on their own phone rarely signs in again. Sessions of managed
  accounts (§7) last **90 days**, extended while used, because signing a child in again needs a
  guardian.
- The security page lists every active session (device, last used) and can end any of them, or all
  but the current one.

  > **Clarification (2026-12-25):** a browser has one session at a time. Signing in on one that is
  > still signed in, in whatever way and to whichever account, ends the session it had. Push on that
  > device stays on for the same account, and ends for another
  > ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification). A sign-in that fails, or
  > still waits for a code, ends nothing.
- **Sensitive actions ask to confirm identity again** (passkey, or password and TOTP where required)
  if the last sign-in is more than 10 minutes old: changing e-mail, password, passkeys or two-factor
  settings, deleting the account, approving a device (§4), and, for heads, removing a member or
  handing over the head role.

  > **Clarification (2026-12-23):** asking for *Download my data*
  > ([ADR-0012](0012-privacy-and-data-protection.md) §6) and downloading the file need a recent
  > sign-in too, as other sensitive actions do. When the last one is more than 10 minutes old, the
  > account's page asks to confirm identity first, in the same way.
  > [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3 leaves this as it is: neither
  > changes how the account signs in.

  > **Clarification (2026-12-25):** every page that needs a sign-in ends with a button to sign out of
  > this device, so the list of devices on the security page has one only for the others. Two kinds
  > don't: an error page, which leads to the start page, and the page a new device gets once it is
  > signed in, which has its own beside the question whether it's your account (§4).

### 7. Children

A child can take part in three ways, in increasing independence:

| Level | Who it is for | How the child gets in |
|---|---|---|
| **Profile only** (default) | Young children | No sign-in. Completions are logged on their behalf; a head can open the comparison game for them on a shared device and hand it over ([ADR-0007](0007-onboarding.md) §4) |
| **Managed account** | Children below the digital consent age who use their own (or a family) device | A guardian approves the child's device (§4). No e-mail, username or password |
| **Own account** | From the digital consent age | The child adds and verifies their own e-mail address; from then on it is an ordinary account that the child controls |

**Managed accounts**

- Created by a guardian from the child's profile, with the consent of §9, in one step: *set up
  Sam's tablet*. The tablet shows a QR code, the guardian scans it and approves it as Sam. Done.
- The tablet then offers a **passkey** for Sam (fingerprint or face, or the device's PIN), so Sam can
  sign in again on that device alone if the session ever ends. Without a passkey, a guardian simply
  approves the device again.
- The account has **no password**, so there is nothing for the child to forget or for anyone to
  guess, and nothing to phish. The only ways in are a guardian's approval and passkeys on devices a
  guardian approved.

  > **Clarification (2026-10-08):** the authentication library needs an e-mail address on every
  > account, so a managed account carries a generated one at a reserved domain that can't receive
  > mail (`.invalid`). It is not the child's, is never verified, mailed or shown, and a database
  > check keeps it unverified. Taking the account over (below) replaces it with the child's own
  > address.

  > **Clarification (2026-12-23):** what a managed account can do **for itself**, signed in on the
  > child's device: correct its name, see its devices and sign them out, and add or remove its
  > passkeys, with one of them (§2). A guardian can sign its devices out and remove its passkeys
  > too, as its sign-in methods are the guardians'
  > ([ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3). It **approves no devices**,
  > not even for itself (§4): only its guardians do. Setting an e-mail address, a password,
  > two-factor or recovery codes is refused. Where the app would show its address, it shows its name.
  > It also turns **push** on or off on its own device; what it gets, its guardians choose
  > ([ADR-0014](0014-notifications-and-reminders.md) §3).
  >
  > *Added 2026-12-28:* it chooses its own **language and country**
  > ([ADR-0016](0016-localisation.md) §2), which start as its guardian's.

  > **Clarification (2026-12-24):** the account is made **as the child's first device is approved**,
  > in one change, by a guardian of the profile who is a **head** of its household: it adds an account
  > to a member there. Every guardian of the profile becomes one of the account, and the profile's
  > consent records are linked to it (§9). Its language and conventions start as the guardian's.
  >
  > For **10 minutes after a device signs in by a guardian's approval**, a passkey can be added on it
  > without another factor: the approval is the guardian's say. After that, one of the account's
  > passkeys confirms it, or a guardian approves the device again.

  > **Clarification (2026-12-24):** a guardian sees when each of the child's devices **signed in**, not
  > when it was last used: that would show when the child was online
  > ([ADR-0018](0018-household-safety.md) §3). Beside the child's name stand the names of the
  > households the two are in together, which tells apart two children of one name. A household the
  > guardian isn't in isn't named.

- A **family device** (a shared tablet) can hold the sessions of several children; switching between
  them is a tap. By approving a shared device, the guardian accepts that the children on it can open
  each other's view; completions still record who logged them.

  > **Clarification (2026-12-25):** one rule: a guardian's **approval** puts a child on the device, and
  > a **tap** only changes which of those children is using it. A tap proves nothing about who taps.
  >
  > - Each child has a session of their own there. One is in use, and the others **rest**: someone who
  >   signs in on the device ends no child's session (§6, clarification). Signing out, by the child or
  >   by a guardian (above), takes only that child off the device. So does whatever else ends the
  >   session, such as taking the account over (below).
  > - Whoever approves a child for a device that others use must be a guardian of **every** child on it,
  >   as they can open each other's account from then on, which the approval page says. Otherwise the
  >   page offers no child, and says only to ask a guardian of all of them, or to have the children on
  >   the device sign out there first. The same goes while someone who turned 18 is on it, as they have
  >   no guardian. This is checked when a child is **put on the device**: if someone becomes or stops
  >   being a child's guardian later, nobody is signed out. A guardian can sign their child out there
  >   (above).
  > - Someone who signs in **another way**, such as an adult or a child with a passkey, isn't on the
  >   device: nobody opens their account with a tap, and they open nobody's.
  > - With nobody signed in, the sign-in page shows the **names** of the children on the device, and a
  >   tap goes on as one of them. That is what the guardian accepts for a device at home: whoever holds
  >   it sees those names and can open those accounts, until the child is signed out there.
  > - The 10 minutes after an approval, in which a passkey can be added or the account taken over (below)
  >   without another factor, end for a child once a tap opens their account. So does a confirmation to
  >   add a passkey that wasn't finished.
  > - Someone who turns **18** stays on the device as they were, until they give the account an address
  >   (below), which ends every session. Their security page says that the others can open the account
  >   until then.
  > - A child on a device with others reads on the security page to add a **passkey** that only they can
  >   use. **Push** works there for one child at a time ([ADR-0014](0014-notifications-and-reminders.md)
  >   §7, clarification).
  > - With a managed account, **signing out** takes a guardian's approval or a passkey to come back. So the
  >   button for it is only on the security page, which says so, and not at the end of every page (§6,
  >   clarification). For a child put on the device, the page a new device gets once it is signed in
  >   has none beside the account's name either (§4): it leads to the children on the device and to the
  >   security page.
  > - A child finds who is on the device from the start page, the household's page and the plan. An adult
  >   can sign in from there too, and reads beside the button to sign out that the children stay on it.
  > - A device holds at most **10** children. Beyond that, the one who hasn't used it for longest is
  >   signed out.

- Guardians see the child's devices and can sign any of them out. Two-factor is not offered: guardians
  are the recovery path.
- Guardians set the account's notification preferences
  ([ADR-0014](0014-notifications-and-reminders.md) §3). Once the child takes the account over, they
  are the child's.
- The child sees exactly what any member of their household sees ([ADR-0002](0002-balance-ledger.md)
  §6), and their comparison-game answers are as private from heads as anyone's
  ([ADR-0003](0003-burden-estimation.md) §5).

**Taking part**

- A child with an account acts like any member: they manage their own availability (heads can too),
  propose and accept swaps, pick up work, log completions and add one-off tasks
  ([ADR-0005](0005-membership-and-availability.md) §2, [ADR-0002](0002-balance-ledger.md) §4–§5,
  [ADR-0006](0006-plan-lifecycle-and-completion.md) §3, clarifications).
- For a profile without an account, a head acts on its behalf, and the activity log shows it
  ([ADR-0018](0018-household-safety.md) §5).

**Growing up**

- **Taking over the account** is the child's choice once they reach the consent age: they add and
  verify an e-mail address, and can add a password. Guardians are told, and can no longer approve
  devices for the account. Nothing in the household changes.

  > **Clarification (2026-12-24):** the child asks for it on the account's security page, from the
  > highest consent age of the countries of their households (§9). They type their own address, and
  > show it's them as for adding a passkey: with one of the account's passkeys, or within 10 minutes
  > of a guardian's approval of the device. The address gets the link every new address gets (§2),
  > with the same answer for one that has an account. A page then says what changes, and a button does
  > it, if everything still holds:
  >
  > - The address becomes the account's, and the guardians no longer run it. Each gets an e-mail that
  >   says what changed, without the address ([ADR-0014](0014-notifications-and-reminders.md) §2).
  >   They stay the guardians of the child's **profiles** (§10, clarification).
  > - **Every session ends and every passkey goes.** The child then makes one new way to sign in, a
  >   passkey or a password, as with a reset link (§8), and gets **ten recovery codes** with it, as
  >   the guardians are no longer the way back ([ADR-0030](0030-recovery-codes-for-every-account.md)
  >   §1).
  > - The child accepts the instance's **terms**, as someone who joins by an invitation does (§1).
  > - The page says that the **heads** of the household see the address, as they do every member's
  >   ([ADR-0012](0012-privacy-and-data-protection.md) §3).
  > - The notification choices stay as they were, now the child's to change; what only heads get
  >   follows an adult's defaults. The consent records and the birth date stay as well.
  >
  > The account stays a child's while it has a birth date: it can't start a household (§1), nor accept
  > an invitation to an **adult's** profile (§5). When a head removes the child from a household, the
  > guardians of the **profile** are told (§10).

- At **18**, the member's role changes from `child` to `adult` in each household, and heads are told.
  Their share has already reached 1.0 on the age curve
  ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §4).
- A child cannot be a head.

> **Clarification (2026-12-23):** the app makes the change itself, for a profile without an account
> too, within an hour after the 18th birthday begins in the household's time zone. It looks at who is
> 18 by now, so it catches up when it missed a day. A **paused** household waits until it goes on
> ([ADR-0018](0018-household-safety.md) §8), and a **closed** one unless it comes back. The birth date
> goes, as adults have none ([ADR-0012](0012-privacy-and-data-protection.md) §2), and so does the
> guardianship of the profile ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)).
> Published plans stay as they are, and a share that a head set stays until a head changes it
> ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §4). For a child who is no longer a member,
> the birth date and guardianship go too, and nobody is told. The activity log has no entry of it, as
> nobody did anything ([ADR-0018](0018-household-safety.md) §5).

> **Clarification (2026-12-24):** an account that is the child's **own** loses its birth date with the
> profile, so it is an adult's from then on (§1). One that is in no household follows the date in UTC.
>
> An account that is still **managed** then loses its birth date and its guardians too: nobody approves
> devices for it, signs them out or chooses its notifications any more, and those stay as they were.
> It keeps working where it is signed in. Its security page asks for an address of its own, with the
> steps of taking the account over, whatever the country; no guardian is told of that. Someone who
> can't get in any more, or has no passkey to confirm it with, is **invited again** by a head (§8). In
> no household, the operator helps them by hand, once it is certain who asks, as for a suspended
> account. Downloading the data and deleting the account wait for the address until then.
> Until the address is confirmed, they can't become a head (§3), nor follow the last one
> ([ADR-0018](0018-household-safety.md) §2): without another adult with an account, the household
> closes when its last head leaves, and is paused when that head is suspended (ADR-0018 §8). A paused
> one shows them the page it shows a child, and goes on once they confirm the address.

### 8. Account recovery

- **Forgotten password**: a reset link by e-mail, valid for 30 minutes and once. If two-factor is on,
  the reset also needs a TOTP code or a recovery code, so a stolen mailbox alone is not enough.
- **Lost passkey or device**: sign in on another device, or approve the new device from one that is
  still signed in (§4). Without either, the same e-mail link lets the member register a new passkey
  (plus TOTP or a recovery code if two-factor is on).
- **Managed accounts** are recovered by a guardian approving a device again.
- **Lost everything** (no device, password, passkey, authenticator or recovery code): there is no back
  door. A head can make a new invitation for the member's profile, so the person can link a **new**
  account and keep their household history. The old account is closed. This unlinks the old account
  as in §5, with the same fresh sign-in, log entry and e-mail.
- Every recovery ends all other sessions and e-mails the member.

> **Clarification (2026-12-23):** the e-mail link registers a new passkey for an account that **has a
> passkey**, since it is for someone who lost theirs. It signs nobody in: every session ends, and the
> member then signs in with the new passkey. The account's **other passkeys and its password stay**,
> since the app can't tell which passkey was on the lost device. The e-mail about the recovery says
> that they still work. The e-mail and the sign-in page both say how to remove a lost device's
> passkey on the security page.

> **Clarification (2026-12-24):** it also registers one for an account with **no way to sign in**,
> neither a passkey nor a password, as a child has right after taking over their account (§7).

### 9. Guardians and parental consent

- A **guardian** is an adult account with parental responsibility for a child. Guardianship belongs
  to the child's **account**, not to a household, because a child of separated parents has one account
  in two households ([ADR-0005](0005-membership-and-availability.md) §1). It is a role of its own: a
  guardian needn't be a head anywhere, and stays a guardian after stepping down as head or leaving a
  household. Guardians sign in with two factors, like heads (§3).
- Guardian powers cover the child's **account**: approving devices, seeing and ending sessions,
  consent, notification preferences, recovery and deletion. They are checked against the child's
  account, not a household membership. In a household, a guardian sees only what their role there
  allows ([ADR-0018](0018-household-safety.md) §6).
- The head who creates a child's profile becomes its first guardian. No guardian can remove another;
  each can only step down ([ADR-0018](0018-household-safety.md) §6). A guardian can invite another
  adult as co-guardian (the other parent, possibly in another household) with the same kind of link
  as §5.

  > **Clarification (2026-12-24):** a co-guardian is invited to a child's **managed account**, on the
  > page of the guardian's children. A profile without an account keeps the guardians it has.
  >
  > - Any guardian makes the link, with two factors and a recent sign-in, and not for 7 days after a
  >   recovery with a code ([ADR-0030](0030-recovery-codes-for-every-account.md) §2). There is one per
  >   child, for 7 days, once. It works only while whoever made it could still make it, the account is
  >   managed, and it isn't suspended. Any guardian can revoke it.
  > - Whoever accepts is an adult with two factors and a recent sign-in, and gives a **consent of their
  >   own**, stored as below. Before signing in, the link doesn't say which child it is about.
  > - They become a guardian of the account **and of every profile linked to it**, also one the child left
  >   behind in a household they were removed from. Stepping down goes the same way, over all of them.
  >   The last guardian can't step down.
  > - A new guardian ends what was still being asked about the child, and clears the warning that the
  >   account isn't used ([ADR-0033](0033-ending-a-childs-managed-account.md)), so they are told first.
  > - Stepping down also takes a recent sign-in, and waits after a recovery, but works without two
  >   factors ([ADR-0018](0018-household-safety.md) §6). What they asked, agreed to and the link they made
  >   go with it, and what the only guardian left had asked. The consent they gave is kept, as proof.

- **Consent**: when creating a child's profile, and again when setting up a managed account, the head
  confirms that they hold parental responsibility and consent to the child's use of the service. The
  confirmation is stored with who, when and the text shown. A managed account cannot be created
  without it.

  > **Clarification (2026-10-08):** most young children only have a **profile**. Until the child has
  > an account, the guardianship and the consent record belong to that profile; when a managed
  > account is set up from it (§7), or the child links their own account to it (§5), they move to
  > the account. Consent records of a child with only a profile are kept as long as the profile
  > exists, plus one year ([ADR-0012](0012-privacy-and-data-protection.md) §5, clarification).

  > **Clarification (2026-10-08):** a child's account that already has guardians joins a profile in
  > **another household** through a co-guardian. A guardian of the account invites the other parent
  > as co-guardian (above); a guardian who is also a head of the other household then links the
  > account to that household's profile. The profile's own guardianship ends there: whoever held it
  > and doesn't guard the account can be invited as a co-guardian. The profile's consent record
  > stays with it.

  > **Clarification (2026-12-24):** the profile's own guardianship **doesn't end** when the account is
  > linked (§10, clarification). Everyone with a say over the profile
  > ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)) guards the account first, by a
  > co-guardian's invitation. The account's guardians then guard the profile too. Linking takes a
  > recent sign-in, and isn't possible for 7 days after a recovery with a code
  > ([ADR-0030](0030-recovery-codes-for-every-account.md) §2). Nobody is told, and the activity log
  > doesn't show it. This replaces what the clarification of 2026-10-08 says of the profile's
  > guardianship ending, and of when its guardians are invited.

  > **Clarification (2026-12-24):** a child who **joins with an account of their own** (§5) gets no
  > guardians on it, as after taking one over (§7). The profile keeps its guardians, with their say
  > (§10), and its consent records are linked to the account. Each of those guardians gets the e-mail
  > that a take-over sends, without the address. This replaces what the clarification of 2026-10-08
  > says of the guardianship moving to such an account.

  > **Clarification (2026-12-23):** the guardianship of a profile without an account **ends when the
  > profile becomes an adult's** ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)).

- The **consent age** is that of the household's **country** (13 in Belgium, 15 in France, 16 in the
  Netherlands, 16 where no lower age applies). This adds a **country** to the household, set in
  onboarding step 1 and detected from the time zone
  ([ADR-0007](0007-onboarding.md) §2). For a child in two households in different countries, the
  higher age applies. Any head can change the country later; the new consent age applies from then
  on, to new invitations, managed accounts and take-overs, and existing accounts stay as they are.
- What is stored about children, the legal basis for processing, retention and deletion are the
  privacy ADR's subject.

### 10. Leaving and deleting

- **Leaving a household** ends a membership ([ADR-0005](0005-membership-and-availability.md) §4); the
  account stays.
- **A child can't leave a household on their own.** Any head of the household can remove a child;
  that touches neither the child's account, its guardians nor its other households, and the guardians
  are told. From the consent age, a child can still download their data and delete their own account
  ([ADR-0012](0012-privacy-and-data-protection.md) §6).
- **Deleting an account** ends all its memberships; each household keeps the member's history under
  their name as a profile without an account. A guardian can delete a managed account. How long
  anything is kept afterwards belongs to the privacy ADR.

> **Clarification (2026-12-22):** deleting an account ends each of its **adult** memberships the
> way **leaving** does ([ADR-0005](0005-membership-and-availability.md) §4, clarifications): the
> person becomes a former member of each household, shown as "Former member" or under their name
> ([ADR-0012](0012-privacy-and-data-protection.md) §6). That is what "under their name as a profile
> without an account" above comes to. They choose once, on the delete page, for all those
> households, and "Former member" is chosen until they pick their name. Households they had already
> left keep the choice made for each, which the delete page links to so it can be changed first
> ([ADR-0018](0018-household-safety.md) §2, clarification).
>
> Where they are the household's **last head**, the role passes by the rule, to the adult with an
> account longest in the household ([ADR-0018](0018-household-safety.md) §2, clarification), and
> the delete page names who that gives each household to; someone who wants to name a successor
> leaves that household first. Where no other adult with an account is left, the household closes
> as when they leave, which the delete page warns of.
>
> A **child's** account, deleted by the child or, for a managed account, by a guardian, doesn't
> leave, since a child can't: the child's profile stays a member of each household, without an
> account, and heads act for it as for any profile. The account's guardians keep guarding that
> profile in the households they belong to, and its consent record goes back to the profile it came
> from (§9, clarification). If that profile is gone, the record keeps the child's name and birth
> date, and its year starts, as when a profile is deleted
> ([ADR-0012](0012-privacy-and-data-protection.md) §2, §5, clarifications). Each profile keeps the
> account's birth date, which its heads keep from then on, as for any profile without an account
> ([ADR-0012](0012-privacy-and-data-protection.md) §6, clarification), so nothing changes for the
> child's share, minimum ages or 18th birthday. Where none of the guardians belongs to a household,
> the profile there is left without a guardian, which the delete page warns of without stopping the
> deletion ([ADR-0018](0018-household-safety.md) §2). The child's **burden evidence** goes with the
> account ([ADR-0012](0012-privacy-and-data-protection.md) §6), so the profile's estimates start
> again from the household's baseline, as a member who joins does
> ([ADR-0005](0005-membership-and-availability.md) §4).
>
> The **guardianships** the account holds end with it. The delete page warns when that leaves a
> child without a guardian, but doesn't stop the deletion ([ADR-0018](0018-household-safety.md) §2).
> Consents it gave are kept for their year ([ADR-0012](0012-privacy-and-data-protection.md) §5,
> clarification). Like leaving, deleting an account is not logged, and sends its holder no e-mail
> ([ADR-0018](0018-household-safety.md) §8). Leaving, and deleting an account, send other members
> nothing: no e-mail, push or in-app notice. Work that moves to them simply appears in their plans.
> Heads get only the in-app notice that a member left
> ([ADR-0014](0014-notifications-and-reminders.md) §2).

> **Clarification (2026-12-24):** guardianship of a **profile** stays with the profile while an
> account is linked to it. Its guardians act through the account then (§9), and their say in changes
> to the profile ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)) follows one rule,
> with or without an account. So when a head **unlinks** the child's account (§5), every guardian of
> the profile has the say they had, also one whom a head removed or whose own account was unlinked.
> The account keeps its own guardians and its consent records.

> **Clarification (2026-12-24):** deleting a **managed** account, by
> [ADR-0033](0033-ending-a-childs-managed-account.md):
>
> - Its sole guardian deletes it from the page with their children, with two factors and a
>   recent sign-in (§3, §6), and not for 7 days after a recovery with a code
>   ([ADR-0030](0030-recovery-codes-for-every-account.md) §2).
> - The account's guardians keep guarding the profile in each household they are a member of: whoever
>   doesn't guard it there yet does from then on.
> - The page names only the households the guardian is in. For all others together it says only that in
>   one of them no guardian of the profile is a member, if so
>   ([ADR-0018](0018-household-safety.md) §6).
> - The operator deletes one without suspending it, once certain that every guardian agrees. While it
>   **is** suspended, only the operator does (ADR-0018 §2, clarification).
> - With **more than one guardian**, one asks and every other one agrees, in the app, with two factors
>   and a recent sign-in. The last to agree carries it out, as whoever asked: so only while that person
>   still could themself. Otherwise the request lapses.
> - The others have **7 days**. One who doesn't agree ends the request, also after agreeing first, and
>   whoever asked can withdraw it. There is **one request at a time** for a child.
> - The page says that another guardian asks, and what, never who (ADR-0018 §6). The "yes" of someone
>   who couldn't do it themself by then doesn't count. When an account is deleted, so are the requests
>   it made and its answers; that carries no request out by itself.
> - Whoever asks for the deletion reads the same warning about households no guardian of the profile is
>   in as a sole guardian does. The request itself doesn't say it.
>
> Changing the account's **birth date** goes the same way, and changes it in every household the child
> is in, with the default share it gives. A date that makes the child 18 or older is refused: it would
> end the guardianship, which can't be undone in the app. If the child really is, the operator helps.

## Alternatives considered

- **Magic links or e-mail codes as a sign-in method.** Convenient, but they make the mailbox the only
  factor and were not among the chosen methods; e-mail is kept for verification, invitations and
  recovery only.
- **Required two-factor for everyone.** Stronger, but a hurdle for the household members the app
  most needs to win over. Passkey-first sign-up gives most adults two factors anyway; heads, who hold
  the most power, are required to have them.
- **Usernames and passwords for children.** The obvious design, but children forget passwords, share
  them, and type them into anything that asks. Device approval with passkeys removes the password
  entirely.
- **A QR code that carries a sign-in token** (scanned *by* the new device). Simpler, but anyone who
  photographs the code signs in. In the chosen flow the QR only identifies a request; the session goes
  to the device that made it, after the approver has seen what it is.
- **Child sign-in with a PIN.** Easy, but weak; a passkey unlocked with the device's own PIN or
  fingerprint is just as easy and far stronger.
- **Invitations bound to an e-mail address.** Prevents the wrong person from accepting, but forces
  heads to know and type everyone's address, and breaks when someone signs up with a different one.
  Single use, expiry and unlinking cover the risk.
- **Consent by heads per household.** Simpler, but a child in two households would have two sets of
  consents and two sets of people able to approve their devices, with no link between them.
- **A bundled offline breached-password list** instead of Have I Been Pwned. Nothing leaves the
  server, but the list is large and goes stale. The range query reveals nothing usable.
- **A support desk to recover lost accounts.** Needs staff and identity checks we can't do reliably;
  re-inviting to the same profile keeps the household history without one.

## Consequences

- Transactional e-mail (verification, invitations, resets, security notices) is required from the
  first release. The provider and sending setup belong to the notifications ADR.
- Device sign-in is a flow of our own on top of Better Auth's sessions: a pending-request table, the
  approval endpoint and the waiting device. It is security-critical and needs thorough tests,
  including expiry, reuse and approval by someone who isn't a guardian.
- Children's onboarding takes one scan per device; adults can skip typing passwords entirely.
- A passkey-only account depends on its devices; the device sign-in flow and e-mail recovery are what
  keep that from becoming a lock-out.
- The household gains a **country** field ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §1,
  [ADR-0007](0007-onboarding.md) §2), used for the consent age.
- The 18th-birthday role change, consent age and guardian rules need tests with fixed dates, like the
  rest of the time-based logic.

## Resolved

- **Two-factor is required for heads** (§3): a passkey, or a password with TOTP.
- **Age check at sign-up** (§1): creating a household needs an "18 or older" declaration; otherwise
  the only way in is an invitation, which for children exists only from the consent age.
- **The breached-password check** uses Have I Been Pwned's range query (§2).
- **Children sign in by device approval** (§4, §7), with no e-mail, username or password; the same
  flow lets adults sign in on new devices without a password.
