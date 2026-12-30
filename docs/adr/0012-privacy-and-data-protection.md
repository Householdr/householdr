# ADR-0012: Privacy and data protection

- **Status:** Accepted; in §6, for a child's profile without an account, that any head can correct
  or delete it, and that making a child an adult is refused whatever date is sent with it
  (clarification of 2026-12-23), are superseded by
  [ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md); in §6, that a paused
  household's 14 days stand still (clarification of 2026-12-23), for one the operator closes, and
  what can be done at once, for 7 days after a recovery with a code, are superseded by
  [ADR-0030](0030-recovery-codes-for-every-account.md); in §5, for a guardian of a managed account
  in use, that an account without a sign-in for 24 months is deleted, and in §6 (clarification of
  2026-10-08) and §7, that a guardian alone can change a managed account's birth date or delete it,
  are superseded by [ADR-0033](0033-ending-a-childs-managed-account.md); in Context and §3, that
  heads see a household average is superseded by [ADR-0034](0034-no-household-average.md); for a
  household that closes, that other members aren't told and nothing is sent (§6, clarification of
  2026-12-22), and which e-mails a child gets (§7, clarification of 2026-10-08), are superseded by
  [ADR-0035](0035-members-are-told-when-their-household-closes.md); in §6 (clarification of
  2026-12-22), that only heads see constraints in the app, in §2, the legal basis of what heads set,
  of a former member's records and of a profile's consent records, and in §3, when the operator
  opens data, are superseded by [ADR-0039](0039-what-our-policies-promise.md); in §1, that usage
  figures come only from product events, and in §2, for those figures, the purpose and legal basis of
  household, membership and chore records, are superseded by
  [ADR-0052](0052-insights-for-a-household-and-for-the-operator.md) §3, §5 (2026-12-30)
- **Date:** 2026-10-04
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md) §4 (no reasons for shares),
  [ADR-0002](0002-balance-ledger.md) §6 (visible balances), [ADR-0003](0003-burden-estimation.md) §5
  (private burdens), [ADR-0005](0005-membership-and-availability.md) (availability),
  [ADR-0008](0008-tech-stack.md) §8 (data ownership),
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) (accounts, children, consent)

## Context

Householdr holds data about whole families, including children, and about how people live: when
they are home, what they find hard, how much they do. Under the GDPR, whoever runs the platform is the
**controller** of that data. The members themselves fall under the household exemption; we don't.

Earlier ADRs already made privacy choices along the way:

- No reason is stored for a reduced share, to keep health data out
  ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §4).
- Learned burdens are private to each member; heads see a household average, only with three or more
  contributors ([ADR-0003](0003-burden-estimation.md) §5).
- Balances are visible to the whole household, as a record of work done
  ([ADR-0002](0002-balance-ledger.md) §6).
- Authentication runs on our own servers, with all data in our own database
  ([ADR-0008](0008-tech-stack.md) §8).
- Parental consent is recorded per child, with the consent age of the household's country
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9).

This ADR covers our **hosted service**. Whoever runs a self-hosted instance is the controller of its
data ([ADR-0021](0021-self-hosted-edition.md) §6).

This ADR completes the picture: what is stored and why, who can see it, how long it is kept, who else
touches it, and how people exercise their rights.

## Decision

### 1. Principles

- **Collect only what a feature needs**, and drop a field rather than keep it "in case".
- **Private by default**: anything not needed by others in the household is visible only to its
  owner.
- **No tracking, no advertising, no selling or sharing of data, no third-party analytics.** Usage and
  experiment figures come from our own database: a fixed list of first-party product events, never
  sent anywhere else ([ADR-0015](0015-feature-flags-and-experiments.md)).
- **Only strictly necessary cookies** (the session, and the culture before sign-in), so no cookie
  banner is needed.

  > **Clarification (2026-12-23):** signing in with another device
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §4) needs one more, only on the
  > device that asks (§2, clarification).

  > **Clarification (2026-12-23):** one more recognises a **browser** that signed in before, only to
  > e-mail an account's holder about a sign-in from a new one
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2, clarification). It protects
  > the account, so it is strictly necessary. It holds a random value and lasts **a year** from the
  > last sign-in.

  > **Clarification (2026-12-25):** a device that several children use
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, clarification) has one more,
  > with the **sessions** of the children who aren't using it at the moment. It is a session cookie
  > like the other, and lasts as long as they can: **90 days**. The names it lets the sign-in page show
  > are read on the server each time, never kept on the device. With a session is kept whether it was
  > **opened by a tap**, as that says a guardian's approval no longer counts there.

  > **Clarification (2026-12-28):** someone who chooses **light or dark** themselves
  > ([ADR-0011](0011-accessibility-and-responsive-baseline.md) §3, clarification) gets one more. It
  > holds only that word, for **a year** from choosing it, and goes once they follow the device
  > again. Nothing about it is stored with their account.

  > **Clarification (2026-12-29):** besides those that stay on a device, the app sets
  > **short-lived cookies**, each only while someone does what it is for. Without them that
  > wouldn't work, or a link's token would stay in the address bar
  > ([ADR-0017](0017-security-baseline.md) §4), so they are strictly necessary. Each holds a
  > random value or a code, never a name or an address. Most go as soon as they are used, and all
  > of them at the latest after:
  >
  > - **An invitation's token**, to a household or to guard a child together, each in its own:
  >   **7 days**, as long as a link works at most.
  > - **The token of a link by e-mail** to sign up, to choose a new password or to confirm a new
  >   address, each in its own: **30 minutes**. Recovering an account with a recovery code uses
  >   the one for a new password.
  > - **The token of a link by e-mail** to turn e-mails off or to stop a child's account being
  >   taken over, each in its own: **an hour**, for pressing the button.
  > - **The code of a device to approve**, on the device that approves it: **10 minutes**.
  > - **The request to sign in with another device**, on the device that asks (above):
  >   **an hour**.
  > - **The step between a password and a two-factor code**: **10 minutes**.
  > - **A passkey's challenge**, when one is made or used: **5 minutes**.
  > - **The confirmation that it is them**, before adding a passkey: **10 minutes**.
  >
  > Of those that stay, the session's lasts as long as the session
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6), and the one with the
  > **language** chosen on a browser **a year** from choosing it.

  > **Clarification (2026-12-29):** besides cookies, the browser keeps the **page for when there is no
  > connection** ([ADR-0019](0019-live-updates-and-concurrent-edits.md) §7, clarification): that page in the
  > language of the app, its style and the logo, with the service worker that shows it. It is the same
  > for everyone and holds nothing about a person or a household. It stays until a release or another
  > language replaces it, or the person clears the site's data.

  > **Clarification (2026-12-30):** where someone turned that on for a device, the browser also keeps a
  > **copy of their own tasks** of this week, and what they ticked there that isn't sent yet, by its id
  > ([ADR-0050](0050-your-own-tasks-without-a-connection.md) §2, §5). It holds nothing of anyone else. When
  > it goes is in §3 there; signing out on the device removes it at once. The page for when there is no
  > connection has a script that shows it, which is the same for everyone.
- **Data stays in the EU/EEA.** The hosting ADR picks a provider within that constraint.

### 2. What is stored, why, and on what basis

| Data | Examples | Why | Legal basis (GDPR art. 6) |
|---|---|---|---|
| **Account** | E-mail, name, culture, password hash, passkey public keys, TOTP secret | Signing in, contacting the member about their account | Contract (b) |
| **Child profile** | Name or nickname, birth date | Share by age, minimum ages, consent age, the role change at 18 | Legitimate interest of the household (f); guardian's consent (a, with art. 8) for a managed account |
| **Membership** | Role, share, availability pattern, absences | Making fair plans | Contract (b); for profiles without an account, legitimate interest (f) |
| **Chore records** | Tasks, schedules, plans, assignments, completions, ledger | The product itself | Contract (b) / legitimate interest (f) |
| **Burden evidence** | Comparison answers, post-completion feedback, fitted estimates | Personal weights in allocation | Contract (b) |
| **Consent records** | Who consented for which child, when, to what text | Proof of parental consent | Legal obligation (c) |
| **Security records** | Sign-ins, device approvals, IP address, browser, approximate location | Protecting accounts, notifying of new devices | Legitimate interest (f) |
| **Push subscriptions** | Browser push endpoint and keys | Sending reminders | Contract (b) |
| **Server logs** | Time, path, status, IP address; never request bodies | Operating and debugging | Legitimate interest (f) |
| **Newsletter consent** | Opted in or not, when, the text shown | Sending product news and offers to those who asked ([ADR-0014](0014-notifications-and-reminders.md) §8) | Consent (a) |
| **Product events and experiment assignments** | Which variant a household is in; a fixed list of product events ("comparison round finished"), without content | Measuring experiments and feature use ([ADR-0015](0015-feature-flags-and-experiments.md)) | Legitimate interest (f), with an opt-out |

> **Clarification (2026-10-07):** every **member profile** has a name or nickname, whatever its role:
> heads create profiles without an account for adults too
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1). It is membership data, on the
> same basis as the rest of the membership, and visible like a member's name (§3). The **household**
> has a name and its settings (country, language, time zone, week start day), which heads can change
> ([ADR-0018](0018-household-safety.md) §5); they are chore records of the household and are kept
> while it exists (§5).

> **Clarification (2026-10-08):** a **session** stores no IP address: the device it was started on
> and when it was last used are enough for the security page
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6). The IP address of a sign-in
> is kept only in the security records, for their 90 days (§5).

> **Clarification (2026-12-24):** the record of a device that a **guardian** approved for a child's
> managed account says who approved it, when, and which device, but no IP address, which isn't needed.

> **Clarification (2026-10-08):** **rate-limit counters** ([ADR-0017](0017-security-baseline.md)
> §5, clarification) hold a keyed hash of an e-mail address or IP address, a count and when it
> changed, never the address itself. They protect accounts and keep our e-mail from being abused,
> on the basis of legitimate interest (f), and are forgotten when their window ends (§5).

> **Clarification (2026-10-08):** the **account** also keeps which version of the instance's terms
> its holder accepted, and when ([ADR-0007](0007-onboarding.md) §2, clarification): proof of the
> contract, on its basis (b), kept while the account exists (§5).

> **Clarification (2026-10-13):** an **in-app notification** keeps what happened, for which member,
> when, and what it is about, such as a plan's week, but no text
> ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification). It is a chore record that
> only the member it is for sees, kept 90 days (§5). **Notification preferences** (a channel for
> each category, the quiet hours, whether the e-mail fallback is on) are account data, on the basis
> of the contract (b), kept while the account exists.

> **Clarification (2026-10-13):** a **push subscription** is kept with the account and the session
> of the device it was made on, and deleted when that session ends or the push service says it is
> gone ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification). **When pushes were
> sent** to an account, which the daily ceiling counts (ADR-0014 §4, clarification), is account
> data on the basis of the contract (b), with nothing about what was sent or from which household,
> and is forgotten after two days.

> **Clarification (2026-12-22):** a **former member's** record keeps which account it was
> ([ADR-0018](0018-household-safety.md) §2, clarification). This is membership data, removed when
> the account is deleted. An **account** keeps the **day it was last used**, when a session was
> started or used. A **household** keeps the **day it was last opened** by a member with an
> account. These two days serve only to delete inactive accounts and households (§5), on the basis
> of legitimate interest (f), and are shown to nobody else
> ([ADR-0018](0018-household-safety.md) §3); the account's own day is in its export (§6,
> clarification).
> When the account that gave a **consent record** is deleted, the record keeps that person's name
> and e-mail address. When the child's profile is deleted, it keeps the child's name and birth
> date. Either way it still proves who consented for which child, on the same basis (c). What it
> keeps is shown to nobody, guardians included, and kept only as that proof.

> **Clarification (2026-12-23):** a **child's account** keeps that it is managed, the child's birth
> date and who its **guardians** are
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, §9), on the basis of the
> guardian's consent, while the account exists. A **consent record** also keeps which child's account
> it is for, until that account is deleted. The **security record** of a device approved for a managed
> account keeps which guardian approved it (ADR-0010 §4), for its 90 days (§5) or until that
> guardian's account is deleted. The file made on request (§6) names that guardian. An adult's own
> file has nothing to add: they approved their devices themselves. A **request** to sign in a child's
> device keeps that it is for a child, as long as the request is kept (§5).

> **Clarification (2026-12-23):** a member's record also keeps **whether an account was ever linked**
> to the profile, as a yes or no. It is membership data, on the same basis, kept as long as the
> record. It doesn't say which account it was, so it stays when that account is deleted, and it only
> decides whether a head may delete the profile (§6, clarification). Members who left before this was
> kept count as having had an account, since their records can't tell: the safe side, as a head then
> can't delete them.

> **Clarification (2026-12-22):** the **daily overview's time**
> ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification) is one more notification
> preference, kept the same way. The times **same-day e-mails** were sent to an account, which the
> daily ceiling counts with its pushes (ADR-0014 §5, clarification), are kept as the times pushes
> were sent are, with nothing about what was sent or from which household, and are in the
> account's export with them (§6, clarification).

> **Clarification (2026-12-22):** some **rate-limit counters** count per account, not only per
> e-mail or IP address: wrong two-factor or recovery codes at sign-in
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2, clarification) and requests
> to change the account's e-mail address ([ADR-0017](0017-security-baseline.md) §5,
> clarification). With them, a **two-factor code once used** is remembered for 2 minutes, by the
> account and the code, so that it works only once. Each is kept under a keyed hash of what it
> counts, never the account's id or the code itself, with a count and when it changed, on the same
> basis as the other counters, and forgotten when its window ends (§5).

> **Clarification (2026-12-23):** what **reminders of fixed tasks** and the morning e-mail that lists
> them ([ADR-0014](0014-notifications-and-reminders.md) §4, §5, clarifications) keep, so that none
> comes twice, is on the same basis as other chore records:
>
> - with an **occurrence**, which of its reminders were decided, never when or for whom. It is kept
>   with the occurrence;
> - with an **occurrence**, the **member whose morning e-mail listed it last**. It is forgotten once
>   the member no longer has it, as their next list is made; at once when their membership ends; and
>   otherwise within a day of its window closing;
> - with a **member**, the **day from which their next list may come**, never when one was sent. For
>   their first list it can be the moment that list was planned, and after one failed it is 5 minutes
>   on. It is forgotten when their membership ends, and within a day while reminders or morning
>   e-mails are turned off;
> - with an **assignment**, the **day it went to its member without notice**, whose morning e-mail
>   leaves it out (ADR-0014 §2, clarification). It says nothing about who had it before, and is
>   forgotten within a day of that day ending.
>
> The second and the last are also forgotten at once when the household closes. All of these are
> shown to nobody.
>
> The worker's **finished job** for a push, a same-day e-mail or a morning e-mail holds only ids,
> its own times and, if it failed, why: a code, or a message of the queue's own. It is deleted after
> a day or two.
>
> An **in-app notification** also keeps what it is about (the swap, the tasks, or the member no longer
> in the household), and what the worker needs to send it: when its push and its e-mail are due, which
> tasks its change gave, when to decide whether it needs the same day, and whether it counts toward
> the day's 5 (ADR-0014 §4, §5, clarifications).
>
> As an exception to §6 (clarification), none of this is in *Download my data*. What reminders keep
> and what the worker needs only serve to decide what is still to be sent, and the file has the
> member's assignments already. Of a notification, it has the kind, the day and the week.
>
> A **member's** record also keeps whether a head corrected their profile before the household
> started, for the activity log's start entry ([ADR-0018](0018-household-safety.md) §5,
> clarification). It is membership data, on the same basis as the rest of the membership, is
> forgotten when the household starts, and is in *Download my data* until then.
>
> **Requests for a data export** are one more thing the rate-limit counters count per account
> ([ADR-0017](0017-security-baseline.md) §5, clarification), kept and forgotten as the others are.

> **Clarification (2026-12-24):** the worker's job for the e-mail that a household has closed
> ([ADR-0035](0035-members-are-told-when-their-household-closes.md)) holds only the household's and the
> member's ids and the moment it closed, while it waits a day. Whoever closed it has no such job.
> Finished, it is deleted as those above.

> **Clarification (2026-12-23):** a **rate-limit counter** also counts the invitation links a
> household's heads make ([ADR-0017](0017-security-baseline.md) §5, clarification), under a keyed
> hash of the household's id. It is kept and forgotten as the others are.

> **Clarification (2026-12-23):** for the **path** in the server logs, the app's logs name a page by
> its **route**, never by its address, and the page someone came from (the `Referer` header) isn't
> logged: an address can hold answers the app doesn't keep, such as those about the home
> ([ADR-0007](0007-onboarding.md) §2). A proxy in front of the app should keep neither the full
> address nor the `Referer` in its log.

> **Clarification (2026-12-23):** a **consent record** keeps the birth date the child's profile has
> when it is deleted. A profile that was made an adult's before has none any more, as adults have no
> birth date, so the record then keeps the name only.

> **Clarification (2026-12-23):** a browser that asks to be signed in from another device
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §4) gets a **cookie** with a random
> value, for an hour. It ties the request to that browser and counts its requests
> ([ADR-0017](0017-security-baseline.md) §5, clarification). We keep only a keyed hash of it.

> **Clarification (2026-12-25):** that request also keeps which **sessions of children** the device
> has ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, clarification), to tell
> whoever approves it that children use it. The approver doesn't see who they are. It goes with the
> request (§5).

> **Clarification (2026-12-23):** for each **browser that signed in** to an account
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2, clarification) we keep a keyed
> hash of its cookie and the account together, and when it last signed in, on the basis of legitimate
> interest (f). The same browser has another hash for each account, so nothing shows that people
> share one. As an exception to §6, neither these nor the requests to sign in a **new device**
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §4) are in *Download my data*:
> their hashes say nothing without the browser's own cookie, and an approved device is in the
> security records, which are.

> **Clarification (2026-12-23):** the **operator's log** of suspended accounts
> ([ADR-0018](0018-household-safety.md) §8, clarification) keeps the account's id, when it was
> suspended and when that ended, a reason from a fixed list and a case number, without free text. It
> accounts for a decision about someone, on the basis of legitimate interest (f). Only the operator
> sees it. As an exception to §6, it isn't in *Download my data*: the account's holder gets it on
> request.

> **Clarification (2026-12-23):** the **account** also keeps **hashes of its recovery codes**, never the
> codes, when it was recovered with one, and until when risky actions wait after that
> ([ADR-0030](0030-recovery-codes-for-every-account.md) §1, §2). They are for signing in and protecting
> the account, on the basis of the contract (b), kept while the account exists.

> **Clarification (2026-12-23):** a head's **proposal** that a member becomes head keeps who asked whom
> and whether the head steps down, until it is answered, withdrawn or lapsed
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3, clarification).

> **Clarification (2026-12-23):** a **head's** record also keeps whether they agreed to delete the
> household (§6), until that is cancelled or lapses, the household is restored, or it is deleted.

> **Clarification (2026-12-23):** a **member's** record also keeps when an account was last unlinked from
> it, to hide the exact completion times and the points of each task from before
> ([ADR-0030](0030-recovery-codes-for-every-account.md) §3), and an **invitation** which head invited
> someone again. The first is kept with the membership, the second until the invitation is accepted,
> replaced or revoked. As an exception to §6, neither is in *Download my data*: they are about how the
> profile is linked, not about the person.

> **Clarification (2026-12-23):** a **member's** record also keeps **that their first round of the
> comparison game is over**, finished or skipped, so that it isn't offered again
> ([ADR-0007](0007-onboarding.md) §4, clarification). It is membership data, on the same basis, says
> nothing of the answers, and is forgotten when the membership ends or the account is unlinked, as the
> answers are. It is in *Download my data*.

> **Clarification (2026-12-23):** a **ledger entry** for a head's correction
> ([ADR-0002](0002-balance-ledger.md) §7, clarification) also keeps which head made it and why, from a
> fixed list, never as text. It is a chore record like the rest of the ledger, and in the export of the
> member whose balance it is. A head who leaves shows in it as they chose to appear (§6).

> **Clarification (2026-12-23):** the **account** also keeps the number of the newest entry of
> *What's new* it has seen ([ADR-0032](0032-whats-new-ships-with-the-app.md)), so that its "new"
> marker goes away on every device. It is account data on the basis of the contract (b), shown to
> nobody else, and kept while the account exists.

> **Clarification (2026-12-24):** an **assignment** that was swapped also keeps **what it cost before
> its first swap**, which the week's settlement charges, as a swap doesn't change what anyone owes
> ([ADR-0002](0002-balance-ledger.md) §5). It is a chore record on the same basis, kept with the
> assignment, and forgotten when the assignment goes to someone else than by a swap. It is shown to
> nobody, and as an exception to §6, it isn't in *Download my data*: it is about whoever had the task
> before, not about the member who has it.

> **Clarification (2026-12-24):** a child's **member record** also keeps whether a head approves their
> completions, and a **completion** whether it still waits for that
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §4, clarification). They are membership data and
> chore records, and in the child's export. Who approved one, and when, isn't kept.

> **Clarification (2026-12-24):** to warn of deleting what is inactive (§5), an **account** and a
> **household** also keep the day the warning was last queued, and the account and each **head's**
> record the day its e-mail said the deletion is. An account e-mail about a household, or about an
> unused account of a child, keeps which one while it waits. All of it is on the basis of the contract
> (b), for this alone. It is shown to nobody, and forgotten as soon as the account is used or the
> household opened. As an exception to §6, it isn't in *Download my data*: asking for that uses the
> account, and the e-mail itself told them.

> **Clarification (2026-12-24):** while the guardians of a child's managed account decide something
> together ([ADR-0033](0033-ending-a-childs-managed-account.md)), the app keeps the **request**: which
> guardian asks, for which child, what (deleting the account, or a new birth date) and until when, and
> **who agreed** so far. It is on the basis of the contract (b), and for the new birth date the
> guardian's consent. The other guardians see what is asked, not by whom. It is deleted as soon as it
> is over: carried out, refused, withdrawn or lapsed, and otherwise after 7 days. *Download my data*
> has what the account asked and agreed to.
>
> The same holds for a child's **profile** without an account
> ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)): which head asks, for which
> profile, what (deleting it, or a new name and birth date), until when, and who agreed. It goes too
> when the child, or whoever asked, leaves the household.

> **Clarification (2026-12-24):** an **invitation for a co-guardian**
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9) keeps for which child, who made
> it, when, until when, and a hash of the link, on the basis of the contract (b). It is deleted once it
> is used, revoked or replaced, after 7 days, or with the account of whoever made it. *Download my
> data* has the ones the account made, without the link.

> **Clarification (2026-12-28):** the reminders of someone without an account go to their guardians
> in the household, or to its heads ([ADR-0014](0014-notifications-and-reminders.md) §2,
> clarification). So an **occurrence** keeps the **members whose morning e-mail listed it**, no
> longer only the last one, and whose it was then, each forgotten as the clarification of 2026-12-23
> on reminders says. It also keeps **for whom a reminder was decided**, as each has their own quiet
> hours, only until it was for all of them, or at most a day after its window closed. An **in-app
> notification** of such a reminder also keeps whose tasks it is about.

> **Clarification (2026-12-28):** the private **address of a member's own calendar**
> ([ADR-0041](0041-your-own-tasks-in-your-calendar.md) §2) is account data on the basis of the contract
> (b): only its token's hash and the day it was made. It is kept until the address ends, and *Download
> my data* says since when there is one.

> **Clarification (2026-12-28):** the **access keys** someone makes for their own tools
> ([ADR-0025](0025-public-api-and-connected-apps.md) §2) are account data on the basis of the contract
> (b): each key's hash, its name, whether it may mark tasks done, and the day it was made. With a key go the
> devices on which the notice about it was seen. It is all kept until the key ends, a year after it was made
> at the latest. How often a key is used is counted for an hour, as other limits are.

> **Clarification (2026-12-30):** a **connection with an AI assistant** that someone allows
> ([ADR-0053](0053-connect-an-assistant-with-allow.md)) is kept as an access key is, and as long. It also
> has which assistant it is, and the hashes of its code and tokens with until when they work; for 30 seconds
> its last answer, encrypted. *Download my data* lists it, without those hashes. A **cookie** keeps what the
> assistant asked while someone signs in, for 10 minutes at most, and goes once it was used. Which companies
> get the tasks is in §8, clarification.

> **Clarification (2026-12-28):** for the **weekly summary**
> ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification), the **notification
> preferences** also keep since when it is on, so that it starts with the next plan. A **member's**
> record keeps when the plan of their last summary was published, so that none comes twice, and, after
> one failed, when to try again; never when one was sent. Both are forgotten when their membership
> ends, and otherwise the night after they are over. They are shown to nobody, and aren't in *Download
> my data*, like what reminders keep (clarification of 2026-12-23).

> **Clarification (2026-12-30):** a **session** also keeps whether its browser keeps a copy of the
> person's own tasks ([ADR-0050](0050-your-own-tasks-without-a-connection.md) §1), on the basis of the
> contract (b). It is off until they turn it on, goes with the session, and is in *Download my data*. The
> copy itself is only on the device.

What is deliberately **not** stored:

- **No reasons**: not for a reduced share, not for an absence, not for sudden unavailability. "I can't
  today" is all the app asks; "sick" is never a stored state.
- **No birth date for adults.** Nothing in the product needs it.
- **No e-mail address, username or password for children** with a managed account
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7).
- **No free-text notes about members.** Task names and descriptions are free text, but nothing
  attaches text to a person.
- **No location tracking.** The approximate location of a sign-in is derived from its IP address,
  shown to the account owner, and kept only as long as the security record.

> **Clarification (2026-12-28):** while a child is **taking their account over**, the app keeps the new
> address and how far it is, and the operator's log what the operator decided about it
> ([ADR-0043](0043-taking-an-account-over-takes-7-days.md) §6).

### 3. Who sees what

| Data | The member | Other members | Heads | Guardians | Operator |
|---|---|---|---|---|---|
| Name, role | ✅ | ✅ | ✅ | ✅ | Only as below |
| E-mail address | ✅ | ❌ | ✅ (own household) | ✅ (own children) | Only as below |
| Plans, completions, balances, history | ✅ | ✅ | ✅ | ✅ | Only as below |
| Availability: when someone is away | ✅ | Dates only | Dates only; edit only for children and profiles without an account | ✅ (own children) | Only as below |
| Share | ✅ | ❌ | ✅ | ✅ (own children) | Only as below |
| Exact completion times | ✅ (own) | Day only | Day only | Day only | Only as below |
| Own burden estimates and answers | ✅ | ❌ | ❌ (average only, §3 of ADR-0003) | ❌ | Only as below |
| Sessions, devices, security records | ✅ | ❌ | ❌ | ✅ for managed accounts, without location | Only as below |
| Household activity log ([ADR-0018](0018-household-safety.md) §5) | ✅ | ✅ | ✅ | As members | Only as below |

Exact completion times are shown to others for fixed-window tasks, where the window is the point
([ADR-0018](0018-household-safety.md) §3). Guardians see a child's availability and share only in
households they belong to themselves (ADR-0018 §6); children with an account see what any member sees
and edit their own availability, which heads can edit too
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7).

> **Clarification (2026-12-26):** one more row, the same as the one for the share
> ([ADR-0039](0039-what-our-policies-promise.md) §1):
>
> | Data | The member | Other members | Heads | Guardians | Operator |
> |---|---|---|---|---|---|
> | Constraints: tasks that always or never go to them, or that they may do below the minimum age | ✅ | ❌ | ✅ | ✅ (own children) | Only as below |

**The operator** (whoever runs the platform) has no admin screen that shows household content.
Production data is opened only to fix a problem a member reported or to handle a security incident,
by the fewest people possible, and every such access is logged with its reason.

### 4. Security of the data

- TLS for every connection, with HSTS. Passwords hashed with a slow hash; TOTP secrets encrypted in
  the application before they reach the database; disks and backups encrypted (the hosting ADR names
  how).
- Tenant isolation with row-level security ([ADR-0008](0008-tech-stack.md) §9).
- The rest is ordinary engineering: least privilege, dependency updates
  ([ADR-0009](0009-development-workflow-and-releases.md) §7), no secrets in the repository.
- Field-level encryption of other data is not used: it would complicate every query for little gain
  on top of disk encryption and tenant isolation.

### 5. Retention

| Data | Kept |
|---|---|
| Account, memberships, chore records | While the account or household exists |
| Burden evidence | While the membership exists; deleted when the member leaves |
| Security records (sign-ins, device approvals) | 90 days |
| Server logs | 14 days |
| In-app notifications | 90 days ([ADR-0014](0014-notifications-and-reminders.md) §7) |
| Product events | 180 days; experiment results are kept only as aggregates |
| Newsletter consent | Until withdrawn, then the record of the withdrawal for 3 years |
| Pending invitations, device sign-in requests | Deleted 7 days after they expire or are used |
| Data exports (§6) | 24 hours |
| Consent records | As long as the child's account exists, plus one year |
| Backups | 30 days rolling, so deleted data is gone from backups within 30 days |
| **Inactive accounts** | No sign-in for **24 months**: warned by e-mail, deleted 30 days later unless they sign in |
| **Inactive households** | No activity for **24 months**: heads warned, deleted 30 days later |

> **Clarification (2026-10-08):** a **pending e-mail verification** of a sign-up
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, clarification) is kept like a
> pending invitation: deleted 7 days after it expires or is used. **Consent records** of a child
> with only a profile are kept as long as the profile exists, plus one year
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9, clarification).

> **Clarification (2026-10-08):** **rate-limit counters** are forgotten when their window ends, at
> most 24 hours after they last changed ([ADR-0017](0017-security-baseline.md) §5, clarification).

> **Clarification (2026-10-14):** an e-mail's **unsubscribe link**
> ([ADR-0014](0014-notifications-and-reminders.md) §6, clarification) is account data on the basis
> of the contract (b): only its token's hash, the account and when it expires. It is deleted when
> it is used, or when it expires 30 days after its e-mail was sent.

> **Clarification (2026-12-22):** a **consent record's** year starts once neither the child's
> profile nor an account of the child exists any more. The account that gave it being deleted
> doesn't start it (§2, clarification). **Inactivity** counts from the day an account was last used
> and the day a household was last opened (§2, clarification). Accounts and households that
> existed before those days were kept count from the day they were first kept. An inactive account
> is deleted as if its holder deleted it
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10, clarification), shown as
> "Former member". An inactive household is deleted as §6 deletes a household after its grace
> period, with everything in it except the consent records, which keep the child's name and birth
> date (§2, clarification) and are kept for their year. It gets no grace period of its own, since
> its heads were warned 30 days before, and it isn't deleted if a member with an account opens it
> in those 30 days, as an account isn't if its holder signs in.

> **Clarification (2026-12-22):** a **link to confirm a new e-mail address**
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, §2) is account data on the
> basis of the contract (b): only its token's hash, the account, the new address and when it
> expires. It is deleted when it is used or a newer one replaces it, and otherwise 7 days after it
> expires, as a pending e-mail verification of a sign-up is. The **account e-mails** about a change
> hold the address they go to until they are sent
> ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification): the new address for the
> link, the previous one for the notice that it changed. While the link works, the new address it
> confirms is in the account's export, without the token (§6, clarification).

> **Clarification (2026-12-22):** an **account e-mail** waiting to be sent
> ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification) is deleted once it is sent,
> or once its last try fails. One to an address rather than to an account (a link to sign up or to
> confirm a new address, or the notice to the previous address) holds that address until then; the
> others hold only the account. Whatever becomes of its job, a sweep deletes any account e-mail
> older than 3 days. Its retries wait at most about 34 hours in all, so only one whose job ended
> without a last try, or never ran while the worker was down, is ever that old.

> **Clarification (2026-12-25):** a **push to a guardian** about a child
> ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification) is kept with the guardian's
> account until it is sent or dropped: what happened and when, not which child or household. A sweep
> deletes any that is over a day old, and suspending the account deletes those waiting.

> **Clarification (2026-12-28):** one with a link to sign up also holds the **language** its page was
> in, since whoever gets it has no account to say so
> ([ADR-0014](0014-notifications-and-reminders.md) §6), and goes with the rest of the row.

> **Clarification (2026-12-23):** the token of an **unsubscribe link** expires at the end of a day:
> it is kept for at least 30 days, until the end of that day in UTC, unless it is used or dropped
> sooner. The stored expiry then doesn't show the moment its e-mail went.

> **Clarification (2026-12-23):** a **new password**, set on the security page or through a reset
> link, also ends a change of the account's e-mail address under way
> ([ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3). The link to confirm the new
> address, and its e-mail if that wasn't sent yet, are then deleted at once.

> **Clarification (2026-12-23):** the **operator's log** of suspended accounts (§2, clarification) is
> kept until **1 year after the suspension ended**: when it was lifted, or when the account was
> deleted. The account's id leaves the log with the account; the case number stays.

> **Clarification (2026-12-28):** an open **take-over** (§2, clarification) is deleted as soon as it is
> done or ends. The operator's log of it is kept for **1 year** after the decision
> ([ADR-0043](0043-taking-an-account-over-takes-7-days.md) §6).

> **Clarification (2026-12-23):** a **browser that signed in** (§2, clarification) is kept for **1 year**
> after its last sign-in to the account, or until the account is deleted, or recovered from another
> browser ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §8).

> **Clarification (2026-12-24):** the days an account was last used and a household was last opened
> (§2, clarification) are days in **UTC**. When a **suspension** ends, the account's inactivity
> starts again from that day, and when a **pause** ends, so does the household's. That is how these
> periods stand still meanwhile ([ADR-0018](0018-household-safety.md) §8, clarification): the 24
> months never count a day on which nobody could sign in or open the household. **Restoring** a
> household counts as opening it.

> **Clarification (2026-12-24):** how what is **inactive** is warned of and deleted:
>
> - The e-mail names the **day** of the deletion: the first one after 30 whole days, in UTC. The job
>   runs after noon in UTC, when that day has begun in every time zone. The day
>   counts only once the e-mail was handed over to be sent. Nothing is deleted without one, however
>   long that takes: a warning that wasn't sent is tried again after a week, with its own 30 days, and
>   the operator's log says how many weren't, never whose.
> - A **household** is deleted when a head it has **then** was warned, on the last day any of its heads
>   was told. When the head role passed to someone else meanwhile, the new head is warned first.
> - A **paused** or **closed** household and a **suspended** account are neither warned of nor deleted
>   this way.
> - A **child's own account** goes like an adult's, but their profile stays
>   ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10).
> - For a **managed account**, each guardian gets the e-mail. It is deleted once at least one of them
>   was told, on the last day any of them was
>   ([ADR-0033](0033-ending-a-childs-managed-account.md)). Without a guardian, as at
>   18 until it has an address of its own, there is nobody to warn, so it is neither warned of nor
>   deleted this way.
> - The guardian of a managed account that was used in the last 24 months isn't inactive. A warning
>   from before the child used it counts no more. While someone guards a managed account, their own isn't
>   deleted this way, whichever day they were told: the child's goes first.

> **Clarification (2026-12-24):** a **session** is deleted once it has expired, as nobody can use it any
> more.

> **Clarification (2026-12-24):** the **name of a former member** who shows as "Former member" is deleted
> once no account can change that any more: at once when their account is deleted (§6), and otherwise
> within a day. Until then it stays, as the choice stays theirs
> ([ADR-0018](0018-household-safety.md) §2, clarification). A profile that never had an account keeps
> its name until a head deletes it (§6, clarification). With the name goes what deleting a profile
> takes: a child's **birth date** and guardians, their notifications, and the shares kept for them once
> the weeks they were in are settled. A **consent record** about them then keeps the name and birth
> date, and its year starts.

> **Clarification (2026-12-24):** a **former child's profile** is kept, with its name and birth date,
> while a guardian still decides about it: one with a say in it
> ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)), other than the head who
> removed the child, or any of them if the activity log doesn't say who that was. It goes within a day
> once no such guardian is left, as when they leave the household or delete their account, or when the
> child turns 18. Until then a guardian who wants it deleted asks the operator, as ADR-0029 says for a
> former member's profile. When the child's own account is deleted, its former profiles still go at
> once.

> **Clarification (2026-12-24):** when a child's account is linked to their profile in **another
> household** ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9), that profile's
> **consent records** stay with the profile alone. Their year starts when the profile goes, also while
> the account exists, which has consent records of its own. While it is linked, they are in the
> child's file (§6).

Deletion jobs run in the worker like any other scheduled job ([ADR-0008](0008-tech-stack.md) §10).

### 6. People's rights, built into the product

Self-service wherever possible, so exercising a right never needs an e-mail to us:

- **Access and portability**: *Download my data* produces one JSON file with everything about the
  account across all its households: profile, memberships, completions, ledger entries, availability,
  and the member's own burden estimates and answers. It is built in the background and offered for 24
  hours.
- **Rectification**: everything about yourself is editable in the app; a head corrects household
  records ([ADR-0002](0002-balance-ledger.md) §7).
- **Erasure**: deleting the account
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10) removes the account, its
  credentials, sessions, security records and burden evidence at once. The household's records of what
  the person did stay, because the other members' balances depend on them, but the person chooses
  whether they appear under their **name** or as **"Former member"**.
- **Household deletion**: any head can start deleting a household; it goes ahead once every other
  head has confirmed. Everything in it is deleted after a 14-day grace period, in which any of those
  heads can restore it.
- **Objection and restriction**: by contacting us, answered within one month, as are all requests.

  > **Clarification (2026-12-26):** someone **without an account** who objects to their profile can
  > have the operator delete it, once it is certain who asks; for a child, a guardian asks. The
  > operator does it with a command, which first shows what it would do, for a current or a former
  > member. The same is left as when a head deletes a profile (below): the nameless record the
  > others' balances depend on, and a child's consent record for its year (§5). Unlike a head, the
  > operator also deletes a profile that **had an account before**. A head can't, as how the history
  > shows someone is that person's choice; here that person asks, and has no other way. While an
  > account is linked, its holder does this in the app instead; that of a former member stays linked
  > until it is deleted ([ADR-0018](0018-household-safety.md) §2, clarification). An account that was
  > unlinked may have been the wrong person's
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §5, clarification), so having had
  > it isn't enough to be certain who asks. It is the person's own wish, so it goes as leaving does
  > ([ADR-0018](0018-household-safety.md) §2, §8): the heads are told in the app that a membership
  > ended, nobody is told about a former member, and the activity log has no entry. The command names
  > the guardians who have a say in a child's profile
  > ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)); if they may disagree, the
  > operator decides by hand.

- **Profiles**: any head can correct or delete a profile without an account. When the person links
  an account, they see everything that was recorded about them and take over these rights
  themselves: they correct their own name, while heads keep a child's birth date and role (the switch
  to adult at 18 stays automatic, [ADR-0010](0010-identity-invitations-and-childrens-accounts.md)
  §7). Nobody can turn an adult with an account into a child.

  > **Clarification (2026-10-08):** once a child has an account, the birth date is the account's,
  > and the child's **guardians** keep it instead of the heads of each household, so all of the
  > child's households share one consent age and one 18th birthday
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1, clarification). Heads keep
  > the birth date of a profile without an account, and the role as before.

  > **Clarification (2026-12-24):** once a child's account is their **own**, nobody changes its birth
  > date in the app. The child asks the operator, who looks at a document that shows it.

  > **Clarification (2026-12-23):** a head can also delete the profile of a **former member who never
  > had an account** (§2, clarification), from that former member's balance. It works as for a
  > current profile, with a recent sign-in, and leaves only the nameless record the others' balances
  > depend on. The household sees a former member without a name, so the page doesn't give one
  > either. The profile of a former member who had an account is never a head's to delete: how the
  > history shows them stays that person's choice ([ADR-0018](0018-household-safety.md) §2).

  > **Clarification (2026-12-23):** the same goes for a **current member**: a head deletes only a
  > profile that **never had an account** (§2, clarification), a child's included. One that ever had
  > an account can be removed from the household, not deleted, also once it has none any more.

  > **Clarification (2026-12-23):** a head turns a child's profile without an account into an
  > adult's only once the **birth date kept** for the child says they are 18 or older. Until then it
  > is refused, whatever date is sent with it.

> **Clarification (2026-12-22):** *Download my data* holds everything about the account, as
> above, and any data about the account that is added later (§2). Today that is:
>
> - The **account**: its name, e-mail address, culture and terms, when it was created and the day it
>   was last used (§2, clarification), its **sign-in methods** without anything secret (passkey
>   names and dates, and whether two factors are on), its **sessions** without their tokens, its
>   **guardianships** (which children's profiles or accounts it guards), its **notification
>   preferences**, its **push subscriptions** without their keys, when pushes were sent to it (§2,
>   clarification), and its **in-app notifications**.
> - For each household it is in, or has left as a former member
>   ([ADR-0018](0018-household-safety.md) §2, clarification), the person's own:
>   - profile and role
>   - share, and its changes
>   - availability (absences, times they couldn't, temporary shares)
>   - constraints set on them, which in the app only heads see
>     ([ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, clarification)
>   - their assignments in each plan
>   - completions they logged or were credited for, with the exact times of their own
>   - swaps they proposed or answered ([ADR-0002](0002-balance-ledger.md) §5)
>   - ledger entries
>   - burden estimates, comparison answers and feedback
>   - consents they gave
>   - the activity log's entries by or about them, up to when their membership ended
>
> A household closed for deletion counts until it is deleted, so the file never depends on its
> heads ([ADR-0018](0018-household-safety.md) §2). Security records and newsletter consent join the
> file once they are built. Tasks appear by name. Other people appear only by the name the
> household shows them under, without anything else of theirs. In a household they were removed
> from, the file shows that and when they were removed, not which head did it: the activity log
> makes power visible inside the household ([ADR-0018](0018-household-safety.md) §5), which they
> are no longer in.
>
> The worker builds the file. The *export ready* e-mail
> ([ADR-0014](0014-notifications-and-reminders.md) §2) links to the account's own page, where the
> file downloads only while signed in to that account. The e-mail carries no token. There is one
> export at a time, kept 24 hours (§5): a new one can be asked for once the last has been
> downloaded or has expired, and replaces it. Its e-mail goes only to the account's own address, so
> it doesn't count toward the e-mails anyone can make us send to an address
> ([ADR-0017](0017-security-baseline.md) §5).

> **Clarification (2026-12-23):** three more rules for *Download my data*. The second is an exception
> to the list of 2026-12-22 above, in which guarded children the file names and how it names others:
>
> - Asking for it and downloading the file need a recent sign-in, as for other sensitive actions
>   ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6, clarification).
> - The file has the **names of others only while the account shares the household**. In a household
>   it isn't in when the file is made, everyone but the person themselves is "a member", also who
>   shows there as a former member, and also a child whose profile the account still guards or gave
>   consent for: a guardian sees nothing of a household they don't belong to
>   ([ADR-0018](0018-household-safety.md) §6). This is about a child's profile in a household, not a
>   child's own account: once those exist, the file still names it to its guardian. Someone who
>   comes back shares the household again, so the names are there for their earlier membership too.
> - The **consents the account gave** in a household that has been deleted stay in the file while
>   their records are kept (§5), without the household's name or the child's (§2, clarification).

> **Clarification (2026-12-23):** nobody downloads the data of a **managed account** in the app. It
> holds what guardians don't see: the child's answers in the comparison game, the exact times of what
> they did, and households the guardian isn't in (§3, [ADR-0018](0018-household-safety.md) §6). A
> guardian can ask the instance's operator for it, and a child who has taken the account over
> downloads it. A guardian's own file names the children whose accounts they guard.

> **Clarification (2026-12-24):** the file a guardian asks the operator for holds **what §3 lets a
> guardian see**:
>
> - It has the child's name and birth date, their devices, and in the households **that guardian is a
>   member of** the child's membership, share, availability, plans, completions, balance and activity.
> - It leaves out what the child says in the comparison game or after a task, the estimates and the
>   points of a task that follow from it, IP addresses, when a device was last used, and every other
>   household. Of what the child did it gives the day, never the time.
> - What is added to the child's own file later isn't in a guardian's until it is allowed here.
> - Once the account is the child's own, only the child gets the file, whole. So does an adult whose
>   account is still managed at 18 ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md)
>   §7), from the operator.

> **Clarification (2026-12-24):** the file about an account that is a **child's**, or was, also holds
> what others did for the child with it, while that is kept (§5):
>
> - The **consents given for them**, in each household the account is in or was in: the text, its
>   language, the day, and who gave it as the file shows others there (clarification of 2026-12-23).
>   An account that was unlinked has nothing of that household any more, so not these either. The
>   record of a deleted profile, and the name of someone whose account is deleted, are kept as proof
>   only (§2, clarification) and stay out.
> - Which **guardian approved each device** (§2, clarification), by name also where they share no
>   household with the child, as an exception to the clarification of 2026-12-23: it is about the
>   account, not a household.
>
> Neither has an e-mail address. The file a guardian asks for (above) has both too, with the days, and
> the consents only of the households that guardian is in.

> **Clarification (2026-12-24):** a guardian needn't be in the child's household, nor ever have been
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9). So in the files:
>
> - Whoever gave a consent and isn't a member of that household, now or before, is **"another
>   guardian"**, without a name. So is whoever's account is deleted.
> - A household the account never was a member of has **no name**. Neither has one that keeps no
>   membership of theirs any more.

> **Clarification (2026-12-24):** what a guardian **asked or agreed to** about a child, while it isn't
> over, names the child in the guardian's file, as the page where they decide does
> ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)): also a child whose profile
> is in a household they aren't in, as an exception to the clarification of 2026-12-23. Children
> have accounts by now, and the file names those children to the guardians of the account, as that
> clarification says.

> **Clarification (2026-12-22):** **deleting a household** goes in steps:
>
> - Any head **starts** it from the household's settings. Until **every other head** has confirmed
>   there, the household works as before, and any head can cancel it. A head without two factors
>   confirms once they have them
>   ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3). A head who leaves no
>   longer needs to confirm. Someone who becomes head meanwhile has to confirm as well.
> - Starting and confirming it need a recent sign-in, the rule
>   [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6 sets for sensitive actions,
>   since it destroys more than removing a member does. Cancelling and restoring destroy nothing,
>   so they don't.
> - Once every head has confirmed, the household **closes** as when its last adult with an account
>   leaves ([ADR-0018](0018-household-safety.md) §2, clarification): nobody can open it, and
>   nothing is planned or sent for it. For 14 days its heads see only a page that **restores** it.
>   Restoring opens it again as it was. From the moment it closes, its days count as the household
>   being away ([ADR-0005](0005-membership-and-availability.md) §5), so nothing is owed for them, a
>   week settled meanwhile ([ADR-0002](0002-balance-ledger.md) §1, clarification) already counts
>   them so, and restoring needs no correction.
> - After the 14 days it is deleted with everything in it, except the consent records, which are
>   kept for their year (§5, clarification).
> - Starting it and restoring it tell the other heads
>   ([ADR-0014](0014-notifications-and-reminders.md) §2). Other members aren't told, but starting,
>   confirming, cancelling and restoring it are each an entry in the household's activity log
>   ([ADR-0018](0018-household-safety.md) §5), which every member sees while it is open.

> **Clarification (2026-12-23):** when a suspension pauses a household whose deletion had already
> started ([ADR-0018](0018-household-safety.md) §8, clarification), its 14 days stand still until one
> of its heads can act as head again, not only until it resumes. Its heads can restore it then.

> **Clarification (2026-12-23):** what follows when the heads change while a household is being deleted:
>
> - When the last head who hadn't agreed yet **leaves**, **deletes their account** or **steps down**,
>   the household closes, as every head left agreed. The page says so beforehand, and they still
>   choose how the history shows them. During the 7 days after a recovery with a code, it waits as
>   other risky actions do ([ADR-0030](0030-recovery-codes-for-every-account.md) §2).
> - When the only head who agreed does so, the deletion **lapses**.
> - When a head is **suspended** ([ADR-0018](0018-household-safety.md) §8), or declines being head
>   after being named ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3), the
>   deletion is **cancelled**, and the other heads can start again.
> - In a household that has **closed**, nobody becomes head when a membership ends, and the 14 days
>   run on.
> - The activity log shows only a head's own starting, confirming, cancelling and restoring. A
>   deletion that ends in another way gives no entry.

> **Clarification (2026-12-24):** what follows for **restoring** a household:
>
> - It needs two factors, and waits after a recovery with a code
>   ([ADR-0030](0030-recovery-codes-for-every-account.md) §2).
> - Restored on the day it closed, it goes on where it was. After longer, a week without a published
>   plan isn't planned any more, as after a pause ([ADR-0018](0018-household-safety.md) §8,
>   clarification).
> - Once every head who can restore it is suspended, the 14 days stand still until one of them can act
>   as head again, or the operator closes it for good, as a paused household
>   ([ADR-0030](0030-recovery-codes-for-every-account.md) §4): it is deleted 14 days later.

### 7. Children

- The least data of anyone: a name or nickname, a birth date, and their chore records.
- No marketing or promotions in any channel, no e-mails to children, no profiling beyond the burden fit that shapes their own
  chores.

  > **Clarification (2026-10-08):** "no e-mails to children" means no chore or promotional e-mail. A
  > child with their own account ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md)
  > §7) gets the account and security e-mails the account can't work without: verification, password
  > reset and security notices. A managed account's generated address is never mailed
  > ([ADR-0014](0014-notifications-and-reminders.md) §3).

- Guardians can see and manage a managed account and delete it; at the consent age, the child takes
  their account over ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7).
- The walkthrough explains privacy to children in words they understand, including that heads can't
  see their comparison answers ([ADR-0007](0007-onboarding.md) §5).

### 8. Others who touch the data

| Party | What they get | Safeguard |
|---|---|---|
| **Hosting provider** (EU) | Everything, encrypted at rest | Data processing agreement; EU/EEA only |
| **Transactional e-mail provider** (EU) | Recipient address and the message | Data processing agreement; messages contain no more than needed (no chore details in security e-mails) |
| **Browser push services** (Apple, Google, Mozilla) | A push endpoint and the timing of messages; the content is end-to-end encrypted (RFC 8291) | Payloads kept short; no push for children's managed accounts unless a guardian turns it on |
| **Have I Been Pwned** | The first 5 characters of a password hash, nothing else | Not personal data ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2) |
| **GitHub** | Source code and container images | No personal data in either ([ADR-0009](0009-development-workflow-and-releases.md) §11) |

> **Clarification (2026-12-24):** the **browser push services** are those of
> [ADR-0017](0017-security-baseline.md) §6, so Microsoft's too.

> **Clarification (2026-12-28):** a member of 18 or older can let a **calendar service** they choose
> follow their own tasks ([ADR-0041](0041-your-own-tasks-in-your-calendar.md)). It gets the names and
> times of those tasks, and the household's name if they belong to more than one. It fetches them at the
> member's own request; we have no agreement with it.

> **Clarification (2026-12-30):** an adult can also let an **AI assistant** read their own tasks: ChatGPT, of
> **OpenAI**, and Claude, of **Anthropic**, both in the United States
> ([ADR-0053](0053-connect-an-assistant-with-allow.md) §3). They get the names of those tasks and when they
> can be done, the names of the person's households, and, if the person allows that, which tasks they did. They
> get it because that person agreed to it, and may store it. We have no contract with them.

No other third party receives personal data. Error reporting and monitoring, when added, are
self-hosted or EU-hosted, and scrub personal data before anything leaves the application.

### 9. Transparency and accountability

- A **privacy policy** in plain language, in every shipped language, written from this ADR, and a
  short version in onboarding.
- When a head creates a profile for someone without an account, they are asked to let that person
  know; the person sees everything recorded about them once they link an account (§6).

  > **Clarification (2026-12-26):** where the instance has a privacy policy, the page then also gives
  > its link to copy, and asks the head to pass it on the same day, for an adult and for a child. We
  > have no address to tell them ourselves. The policy says what applies to someone another member
  > added.

- A **record of processing activities** (GDPR art. 30), based on §2 and §8.
- A short **data protection impact assessment** before launch, since the service processes
  children's data and models individual behaviour (burdens); it is written from this ADR.
- **Breaches**: a written procedure to contain and assess a breach, notify the data protection
  authority within 72 hours when required, and inform affected members when the risk to them is high.
  Every breach is recorded, notifiable or not.

## Alternatives considered

- **Privacy-friendly analytics** (self-hosted Plausible or similar). Useful for product decisions, but
  another system holding visit data; aggregate counts from our own database answer the questions we
  have now.
- **Asking for consent for everything.** Consent can be withdrawn at any time, which doesn't fit data
  the service can't work without; contract and legitimate interest are the honest bases, with consent
  where the law asks for it (children).
- **Deleting a leaving member's records from the household.** Cleanest for the person, but it rewrites
  other members' balances and history; replacing the name with "Former member" protects the person
  without that.
- **Keeping data forever.** Simpler, but there is no reason to keep an abandoned household or account;
  24 months of inactivity is long enough not to surprise anyone.
- **End-to-end encryption of household data.** Strongest, but the server must read the data to plan,
  allocate and remind, and families lose data when a key is lost.

## Consequences

- Several settings and screens exist for privacy alone: download my data, delete account with the
  name choice, delete household, the security page, and the guardian's view of a child's devices.
- The inactivity and retention rules need scheduled jobs and tests with fixed dates.
- [ADR-0005](0005-membership-and-availability.md) is amended: sudden unavailability is "I can't
  today", with no reason stored. [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §1 is
  amended: adults have no birth date.
- The privacy policy, record of processing and DPIA are documents to write before launch; this ADR
  is their source.

## Resolved

- **The controller is Jens personally**, for now. The privacy policy and processing agreements name
  him; if a company is set up for Householdr later, it takes over as controller and members are told.
- **No legal review before launch.** The privacy policy, record of processing and DPIA are written
  from this ADR on our own reading of the GDPR, and reviewed by a professional later, for example
  when a company is set up or the product grows.
