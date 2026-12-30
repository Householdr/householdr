# ADR-0014: Notifications and reminders

- **Status:** Accepted; in §8 and the consequences, that *What's new* is written in the operator
  console and isn't on a self-hosted instance is superseded by
  [ADR-0032](0032-whats-new-ships-with-the-app.md); in §2 (clarification of 2026-12-22), that
  leaving or deleting an account sends other members nothing, when it closes the household, is
  superseded by [ADR-0035](0035-members-are-told-when-their-household-closes.md), which adds
  *Household closed* to the list; in §2, for a household of one, *Draft ready for review* is
  superseded by [ADR-0036](0036-a-household-of-one.md) §3; in §2, that guardians are told only once a
  child took their account over is superseded by
  [ADR-0043](0043-taking-an-account-over-takes-7-days.md) §4; in §2 (clarification of 2026-12-22),
  that the daily overview counts every task without set times on its date, and doesn't come on a day
  with none for that day, is superseded by
  [ADR-0046](0046-the-daily-overview-tells-what-can-wait.md); in §2, that *swap proposed to you* goes
  to members with an account only is superseded by
  [ADR-0047](0047-a-guardian-answers-a-swap-for-their-child.md) §2
- **Date:** 2026-10-04
- **Deciders:** Jens
- **Related:** [ADR-0005](0005-membership-and-availability.md) §5,
  [ADR-0006](0006-plan-lifecycle-and-completion.md) §5 (what is sent to whom),
  [ADR-0007](0007-onboarding.md) §2, [ADR-0008](0008-tech-stack.md) §7, §10 (Web Push, worker),
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) (security e-mails),
  [ADR-0011](0011-accessibility-and-responsive-baseline.md),
  [ADR-0012](0012-privacy-and-data-protection.md), [ADR-0013](0013-monetisation.md),
  [ADR-0015](0015-feature-flags-and-experiments.md) §5, [ADR-0016](0016-localisation.md),
  [ADR-0017](0017-security-baseline.md) §5, §6, [ADR-0018](0018-household-safety.md),
  [ADR-0021](0021-self-hosted-edition.md)

## Context

[ADR-0006](0006-plan-lifecycle-and-completion.md) §5 fixed *what* is sent to *whom*: reminders go to
the assignee only, a miss is never broadcast, members hear about changes to their own plan, heads hear
about drafts and approvals. This ADR decides *how*: the channels, the timing, what members can turn
off, and how delivery works.

The tension is the usual one. A reminder that arrives at the right moment ("put the PMD bin out
tonight") is the most useful thing the app does between plans; a stream of buzzes is the fastest way
to get it uninstalled. Some members can't receive push at all (an iPhone without the app installed to
the home screen, [ADR-0008](0008-tech-stack.md) §7).

## Decision

### 1. Three channels, each with its own job

| Channel | Job | Notes |
|---|---|---|
| **In-app** | The record. Every notification lands in the member's notification list in the app, whether or not it was also pushed or e-mailed | Nothing depends on push alone ([ADR-0011](0011-accessibility-and-responsive-baseline.md) §6) |
| **Web Push** | Time-sensitive nudges: reminders and changes to your own plan | Standard Web Push with VAPID, no third-party push service of our own |
| **E-mail** | Account and security messages, a fallback for members without push (§5), and promotional e-mail for adults who opted in (§8) | Promotional mail only with consent, on a separate sending stream |

No SMS: it costs money per message and needs phone numbers, which we otherwise don't collect
([ADR-0012](0012-privacy-and-data-protection.md) §1).

### 2. The catalogue

| Event | To | Push | E-mail | Member chooses |
|---|---|---|---|---|
| Your week's plan is published | Each member with assignments | ✅ | Fallback (§5) | Yes |
| **Fixed-task reminder** ("put the PMD bin out tonight") | Assignee | ✅ at window start, plus one nudge 1 hour before it closes if not done | Fallback | Yes |
| **Daily overview** ("3 tasks today") | Member | Optional, at a time the member picks | Fallback | Yes; **off by default** |
| Your plan changed: re-allocation, head reassignment | Affected member | ✅ | Fallback | Yes |
| Swap proposed to you / your swap answered | Member | ✅ | Fallback | Yes |
| Draft ready for review | Heads | ✅ | — | Yes |
| Child's completion awaiting approval | Heads | ✅, batched hourly | — | Yes |
| Plan summary for the coming week | Member | — | Opt-in, weekly | Yes |
| Asked to become head, or named as successor ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3) | That adult | ✅ | Fallback | Yes |
| A member turned 18 and became an adult ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7) | Heads | ✅ | — | Yes |
| A member left or was removed ([ADR-0018](0018-household-safety.md) §6) | Heads | — (in-app only) | — | **No** |
| Household deletion started or restored ([ADR-0012](0012-privacy-and-data-protection.md) §6) | Heads | ✅ | ✅ | **No** |
| Household inactive, to be deleted in 30 days ([ADR-0012](0012-privacy-and-data-protection.md) §5) | Heads | — | ✅ | **No** |
| A child took over their account ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7) | The child's guardians | ✅ | ✅ | **No** |
| A child was removed from a household ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10) | The child's guardians | ✅ | ✅ | **No** |
| New device signed in; password, e-mail address (to the previous address), passkey or 2FA changed; recovery used; account unlinked from a profile ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2, §5, §8) | Account owner | — | ✅ | **No** |
| Verification, invitation, password reset | Recipient | — | ✅ | **No** (only sent on request) |
| Data export ready, account inactivity warning | Account owner | — | ✅ | **No** |

> **Clarification (2026-12-28):** one more security e-mail, with the same channels as a new device:
> **a calendar address was made** ([ADR-0041](0041-your-own-tasks-in-your-calendar.md) §2), to the
> account's owner. It never holds the address.

> **Clarification (2026-12-28):** and another, with the same channel: **an access key was made**
> ([ADR-0025](0025-public-api-and-connected-apps.md) §2), to the account's owner, without the key. The app
> also shows a notice on every device that is signed in, until it was seen there.

> **Clarification (2026-12-30):** a **connection with an AI assistant**
> ([ADR-0053](0053-connect-an-assistant-with-allow.md) §4) is told as an access key that was made is, with an
> e-mail and a notice of its own, once the assistant has taken it up. The notice names the assistant; the
> e-mail says only that it is one.

The Push and E-mail columns are the **defaults**. For every row marked *Yes*, each member chooses
how they get it (§3). Rows marked **No** keep their channels: security and account messages always
reach the person, and a member leaving is shown to heads in the app only, so that leaving stays
quiet ([ADR-0018](0018-household-safety.md) §6).

Product news and offers are a separate, opt-in category with their own rules (§8).

**Never sent**, by design: anyone's miss, anyone else's balance changes, "you're falling behind"
messages, re-engagement nudges ("we miss you"), and promotional **push** notifications.

> **Clarification (2026-10-13):** notifications go only to members **with an account**, and never to
> the member whose own action caused them: a head who publishes a plan early, or starts the household
> now, isn't told about it. *Your week's plan is published* goes to each member with an occurrence
> in that plan. *Draft ready for review* goes to every head when a week's draft is **first made**, by
> the scheduler or by starting now ([ADR-0007](0007-onboarding.md) §3); a head drafting it again
> tells nobody, since the heads know about that draft already.

> **Clarification (2026-12-24):** a child's **managed account** has no address, so its security
> e-mails go to **every guardian** of the account: a device approved, a passkey added or removed, a
> sign-in in a new browser, and the account unlinked from a profile. Each guardian gets them, and
> the e-mail that the child was removed from a household, also the one who did it: they are account
> messages. They say what happened, but never **which child or which household**, since a guardian
> needn't be in that household, nor in any ([ADR-0018](0018-household-safety.md) §6); a link leads
> to the page with their children, except in the e-mail that the child was removed, which
> changes no device. That a managed account isn't used and will be deleted
> ([ADR-0033](0033-ending-a-childs-managed-account.md)) goes to every guardian too, by e-mail alone,
> in the same way: without a name, and with that link. When a guardian asks the others for something
> they decide together (ADR-0033), or a head asks the guardians to agree to a change to a profile
> ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)), each of the **others** gets
> an e-mail in that way too: that their answer is needed within 7 days, not what is asked or who
> asks. What came of it is only in the app. When someone **becomes a guardian** of the account or
> **steps down** ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9), every guardian
> gets an e-mail in that way, whoever did it too: who it is, is only in the app.

> **Clarification (2026-12-25):** the **push** that a child was removed from a household, or took
> their account over, goes to whoever gets the e-mail about it, whatever they chose. It says what
> happened and that there is an e-mail about it, never which child or household; its title is the
> app's name, and it opens the start page. It comes from no household, so it is in no household's
> list (§7): the e-mail is what stays. Otherwise it is a push like any other (§4): it waits for quiet
> hours to end, counts in the day's ceiling, leaves room for reminders and is dropped after a day.
> The quiet hours and the day are read in the time zone of a household the guardian is in, or in UTC
> if they are in none. The settings page shows it as a locked row (§3).

> **Clarification (2026-12-22):** *Your plan changed* goes to each member who is given an
> occurrence in a published plan: by a **re-allocation** after "I can't today" or after a head
> removes a member ([ADR-0005](0005-membership-and-availability.md) §3–§4), or when a **one-off
> task** added after publishing is allocated to them
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §3), since their own plan changed (ADR-0006
> §5); and, for a **head's reassignment** in a published plan, to the member it was taken from and
> to the member it was given to. It never says why the plan changed.
>
> Leaving, and deleting an account, send other members nothing: no e-mail, push or in-app notice.
> Work that moves to them simply appears in their plans. Heads get only the in-app notice that a
> member left (ADR-0014 §2). This is ADR-0018 §8, "Leaving sends nothing to the household beyond
> the membership change heads need", and deleting an account ends each of its adult memberships
> the way leaving does ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10,
> clarification). Work a leave moves keeps its reminders as for any other: for a member who gets
> reminders by e-mail, a fixed task due that day that a leave gives them isn't e-mailed to them
> that day, which follows from ADR-0018 §8, and no e-mail is added for it. A head removing a member
> isn't leaving, so whoever gets their work is told.
>
> A head moving an occurrence in a draft tells nobody, as only heads see a draft
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §2, clarification). *Swap proposed to you* goes
> to the member it is proposed to; *your swap answered* goes to the member who proposed it, whether
> it was accepted or declined, and also when it **no longer applies** as it is accepted, because one
> of its occurrences changed since ([ADR-0019](0019-live-updates-and-concurrent-edits.md) §6): it is
> closed, and tells them so in neutral words ("one of its tasks changed"), never why, so it never
> shows that someone left (ADR-0018 §8). The member who accepted it sees that at once as they
> answer, so isn't told again, and a proposer who has left is no longer a member to tell. The
> proposer of a pending swap closed because accepting another swap moved one of its occurrences gets
> *your swap answered* too, with the same neutral reason, naming nobody: they are waiting for an
> answer (ADR-0006 §5), and ADR-0019 §6 closes a swap with a reason rather than letting it vanish.
> The member it was proposed to did nothing, so gets nothing new; their *swap proposed to you* shows
> that it no longer applies when they open it, never a dead link. *Named as successor* goes to the
> adult the household's last head **named** as they left, at that moment, pushed with the e-mail
> fallback as the catalogue says: they take the role at once and can decline it
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3, clarification), so it is the
> membership change a head needs that ADR-0018 §8 allows. Whoever becomes head by the rule isn't
> asked ([ADR-0018](0018-household-safety.md) §2, clarification), so isn't told, and promoting a
> member to head (ADR-0010 §3) adds its notification when it is built. *A member left or was
> removed* goes to the household's heads, in the app only, as the membership change they need
> (ADR-0018 §8), never to the head who removed them, and names the member as the household's history
> does ([ADR-0012](0012-privacy-and-data-protection.md) §6).
>
> The **daily overview** starts at *only in the app*: it is in each member's list, and "off by
> default" means it is neither pushed nor e-mailed until the member chooses so. It counts the
> member's open occurrences in the published plan that are for today: those at set times whose
> window has a part in today, and those without set times whose date is today
> ([ADR-0004](0004-recurrence-schedules.md) §4). On a day with none, it doesn't come. It comes at
> 07:30 until the member picks another time, read in the household's time zone (§4); chosen by
> e-mail, it is part of that day's morning e-mail (§5).

> **Clarification (2026-12-23):** *your swap answered* also goes to the member who proposed a swap
> when a **head removes** the member it was proposed to, or deletes their profile
> ([ADR-0012](0012-privacy-and-data-protection.md) §6), which closes it. It has the same neutral
> words as for any swap that no longer applies, and names nobody. A head who proposed it themselves
> isn't told, as it was their own action.

> **Clarification (2026-12-23):** *your swap answered* also goes to the proposer when the swap closes
> as it is accepted because one of its tasks may no longer go to them
> ([ADR-0002](0002-balance-ledger.md) §5, clarification). The notice of a swap that closes says only
> that the offer no longer applies, and gives no reason, whatever closed it. This replaces "one of its
> tasks changed" above, which isn't true of every swap that closes.

> **Clarification (2026-12-29):** a waiting swap closes as soon as one of its tasks is done or changes
> hands, and nobody is told ([ADR-0002](0002-balance-ledger.md) §5, clarification). So *your swap
> answered* no longer comes because one of its occurrences changed before it was accepted. It still
> comes when accepting another swap closes it, and in the cases of the two clarifications above.

> **Clarification (2026-12-23):** while the operator has **suspended** an account
> ([ADR-0018](0018-household-safety.md) §8, clarification), nothing is sent to it, by push or by
> e-mail, and what was waiting to be sent is dropped. That is an exception to the rows marked **No**,
> including the notice that an account was unlinked from a profile
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §5).

> **Clarification (2026-12-23):** *asked to become head* doesn't say who asks: the household's page
> does. What is still waiting to be sent is dropped once the proposal is no longer open.

> **Clarification (2026-12-23):** when a child's profile without an account becomes an adult's, its
> other guardians in the household are told **in the app only**, without a choice
> ([ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md)). When a member turns 18
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7), the guardians in the
> household who aren't heads are told in the app only too. The heads' push, or e-mail if they choose
> it, says only that the profile changed, nothing about a birthday or an age (§6).

> **Clarification (2026-12-23):** a **recovery with a code** and the end of an account's link to a
> profile through a **new invitation** are each a security e-mail to that account's address
> ([ADR-0030](0030-recovery-codes-for-every-account.md) §1, §3).

> **Clarification (2026-12-24):** *child's completion awaiting approval* goes to the heads who can
> approve it: with an account and two factors
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3), and never whoever logged it.
> **Batched hourly:** the first one is in the list at once and its push goes out an hour later;
> whatever comes within that hour is part of it. So it says that something waits, without a number,
> a task or a child's name, and leads to the page where heads approve
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §4). Nothing is sent if nothing it told of waits
> any more. By e-mail, for whoever chose that, it joins the next morning e-mail (§5).

> **Clarification (2026-12-28):** the reminder of a fixed task given to someone **without an
> account** goes to that member's **guardians in the household** who have one, or, if there are
> none, to the household's **heads** who do. It says whose task it is, so that it doesn't read as the
> reader's own. For whoever gets it, it follows what §4 and §5 say of any reminder: the reader's own
> choices, quiet hours and *I can't today*, the second one before the window closes, the morning
> e-mail and the checks before it goes. Whose tasks they are stays part of it:
>
> - It comes to each by their own quiet hours, never by someone else's, which its time would show.
> - Reminders due within 5 minutes come as one for each member whose tasks they are (§4,
>   clarification), so a reader's own are never mixed with someone else's.
> - Once the task becomes the reader's own, a morning e-mail that listed it as someone else's doesn't
>   count as having told them: they hear of it as of any task given to them (§5, clarification).
> - Its push also waits while the member who has the task can't, as said for them (*I can't today*).
> - A guardian who isn't a member of the household gets nothing from it, nor does someone who is no
>   longer the guardian, or no longer a member, when it goes out.
> - An account that is **suspended** gets nothing (clarification of 2026-12-23). It still counts, so
>   the heads aren't told in its place, which would show that something is wrong with it.
>
> It tells nobody more than the plan does, which shows every member who has which task and by when.
> Other notifications still go to members with an account only.

> **Clarification (2026-12-28):** the **plan summary for the coming week** lists, by e-mail, what a
> member has to do in a published plan: their open tasks in it as the e-mail is made, each with its
> window if it is at set times, and otherwise with its day, or *any day* if it comes from an earlier
> week, as the plan shows them.
>
> - It is **off until the member turns it on** on the settings page, with one choice for all their
>   households, and starts with the next plan published after that. Children don't get it (§3), nor
>   does a suspended account.
> - It is part of the **next morning e-mail** after the plan is published (§5), so it comes once a
>   week for each household and has no time or unsubscribe link of its own. The one-click
>   unsubscribe turns it off too (§6).
> - It comes **in place of** *your week's plan is published*, which that morning e-mail then
>   doesn't say. If that notification needs the same day (§5, clarification), the summary goes with
>   its e-mail instead, with any still waiting of a plan published before it, and not again in the
>   morning. So nobody gets two e-mails about one plan. A push that the plan is published is a
>   choice of its own, and stays as it is.
> - A head who published the plan early gets it too: they chose it, and it tells what they have to
>   do, not what they did.
> - It leaves out what no e-mail may tell that day (clarification of 2026-12-22: work that a leave
>   moves). With nothing left to do, it doesn't come.

> **Clarification (2026-12-28):** in that summary, a task says *any day* whenever it can be done any
> day of its week ([ADR-0004](0004-recurrence-schedules.md) §4), so that it doesn't look due on the
> day it is planned for. One that comes several times that week belongs to its days, and says its day
> ([ADR-0038](0038-tasks-that-come-several-times-a-week.md) §1). This replaces the part of the
> clarification above that has every task without set times say its day, unless it comes from an
> earlier week.

> **Clarification (2026-12-28):** the **daily overview** says only how many tasks there are, so a lock
> screen shows no names. It comes at its time, or up to an hour later if the worker was interrupted;
> after that there is none that day. So none comes hours later because a task was added or an earlier
> time was chosen. There is none on a day the household is away, as with reminders (§4).
>
> - Its **push** counts again as it goes out, which can be after quiet hours, and doesn't go if nothing
>   is left to do, or once its day is over. Someone who chose a time late in the evening, in their quiet
>   hours, has it in the list only.
> - In the **morning e-mail** it is one line, counted as that e-mail is made, whatever time was chosen.
>   Fixed tasks are in that count and in the day's reminders (§5): the one says how many, the other when.
>   It leaves out what no e-mail may tell that day (clarification of 2026-12-22: work that a leave moves).
> - While its member **can't** ("I can't today", [ADR-0005](0005-membership-and-availability.md) §3) as
>   the push or the e-mail would go out, neither has it, as with a reminder (§4, §5), and none makes up
>   for it later that day. It is in their list.
> - For someone who lives alone it also counts what nobody has, which their plan shows as theirs
>   ([ADR-0036](0036-a-household-of-one.md) §2).
> - Each household has its own, so a member of two gets two. It goes to members with an account only,
>   and nobody gets someone else's.

> **Clarification (2026-12-29):** of the **daily overviews** of a household, a member's list keeps only
> the newest: today's replaces an earlier one, so that they crowd nothing else out. Work that a leave
> moves (clarification of 2026-12-22) counts from the next day on, in the list and the push too, and not
> only in the morning e-mail.

### 3. Preferences

- Each member chooses, for each category, **how they receive it**: by push, by e-mail, both, or only
  in the app's list, from one settings page. The catalogue's channels are the defaults. The fixed
  rows of §2 (security and account messages, and a member leaving) are shown as on and locked, with
  the reason.
- **Children's managed accounts** have push **off by default**; a guardian can turn reminders on for
  them, and sets the account's other preferences (quiet hours, daily overview) until the child takes
  the account over.
- **Children get no chore or promotional e-mail**
  ([ADR-0012](0012-privacy-and-data-protection.md) §7, clarification). A managed account's generated
  address is never mailed ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7,
  clarification). A child with their own account gets only the account and security e-mails of §2
  (verification, password reset, security notices), so a child's choice is push or only the app, and
  the fallback of §5 doesn't apply.
- Preferences belong to the account, so a member of two households sets them once; each notification
  names the household it comes from.

> **Clarification (2026-10-13):** the settings page is the **account's own**, like its security page,
> and is where the quiet hours (§4) and the e-mail fallback (§5) are set too. It lists every
> category the app sends so far, each with a line saying what it is and who gets it, such as
> "heads"; a row of §2 adds its category with its first notification. Every account sees every
> category, so a choice still holds when the account becomes a head. Preferences are kept with the
> account, apart from any household ([ADR-0008](0008-tech-stack.md) §9, clarification).

> **Clarification (2026-10-13):** each category offers four choices: **push and e-mail**, **push**,
> **e-mail**, or **only in the app**, starting at the catalogue's channels. The account and security
> e-mails of §2 are one row, locked on "by e-mail", since they reach the person whatever they
> choose. The **quiet hours** are a start and an end, each a time of day to the minute; they may
> span midnight, and they can't be equal, which could mean no quiet hours or all day. The
> **e-mail fallback** (§5) is on until the member turns it off. **Push** is turned on and off for
> the device in hand on the same page, where the browser can (§7, clarification).

> **Clarification (2026-12-24):** for a child's **managed account**, everything starts as **only in
> the app**. A guardian chooses push or only the app for each category a child can get, and the quiet
> hours, on a page of their own; every guardian of the child can. **Push on a device** is still turned
> on and off on that device, by the child too, as only its browser can.

### 4. Timing: quiet hours and limits

- **Quiet hours**, default **21:30 to 07:30**, adjustable per member. Push notifications that fall
  inside them wait until they end. Security e-mails are sent immediately; e-mail doesn't wake
  anyone.
- Quiet hours and the daily overview's time are read in the **time zone of the household the
  notification comes from**, so a member of two households in different zones needs no zone of their
  own.
- **Fixed-task reminders are planned around quiet hours**: if a task's window starts or closes inside
  them (the bin must be out by 07:00), the reminder moves to the last moment before quiet hours begin
  ("bin out tonight, collection tomorrow morning").
- **Coalescing**: changes to the same person within 5 minutes become one notification ("your plan
  changed: 3 tasks"), so a head rearranging a draft doesn't set off a burst.
- **Ceiling**: at most **5 pushes per person per day**, across their households; anything beyond
  that goes to the in-app list only. Reminders for fixed tasks take priority within the ceiling.
- A reminder is **cancelled if the task is done** before it goes out; the check happens at send time.
- **No reminders** are sent while the household is away
  ([ADR-0005](0005-membership-and-availability.md) §5).

> **Clarification (2026-10-13):** quiet hours run from their start up to their end: with the
> default, a push due at 07:30 goes out at 07:30. A push **held** in quiet hours goes out when they
> end, if its notification still exists then (a removed draft takes its notification along, §7,
> clarification), in the order they came; it isn't merged with others. The ceiling's **day** is the
> calendar day in the time zone of the household the push comes from, and it counts every push sent
> to the account since that day began, from any of its households: for a member whose households
> share a zone, which is nearly everyone, that is simply their day. A push held or sent counts on
> the day it goes out. One over the ceiling is never sent later; its notification stays in the
> list. A push that can't be sent within a day of its notification, held or failing, is dropped
> the same way. To count them, the times pushes were sent are kept with the account, apart from
> any household, and forgotten after two days
> ([ADR-0012](0012-privacy-and-data-protection.md) §2, clarification).

> **Clarification (2026-12-22):** a **fixed-task reminder** goes to whoever has the occurrence when
> it is due, if they have an account: once at the start of its window, and once more 1 hour before
> the window closes if the occurrence is still open then. A window of an hour or less gets only the
> first. One that falls in the member's quiet hours comes at the last minute before they begin
> ("bin out tonight"). A member's reminders from one household that are due within 5 minutes of
> the first of them come as **one** notification and push at the time of that first, naming each
> task; so the start and the nudge of a short window that quiet hours move to the same evening come
> as one. Reminders are only for occurrences in a **published** plan, so none shows a draft
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §2, clarification); one that fell due before
> its plan was published comes when it is, if its window is still open, as after a worker outage.
> A reminder is a notification like any other, in the member's list (§1). When it is due, and
> again as its push goes out, which can be later (held in quiet hours, or tried again, §7), it is
> **checked**, and none comes, or its push isn't sent, when:
>
> - the occurrence is done, skipped, or no longer theirs;
> - the household is away ([ADR-0005](0005-membership-and-availability.md) §5): the household, not
>   a member's own absence, which allocation already counts;
> - its window has closed, so a worker that was down catches up only on reminders still worth
>   sending.
>
> The push of a reminder that would go out while its member **can't** ("I can't today", ADR-0005
> §3) waits: it goes out the moment that ends, at its end or by "I can after all", if its window is
> still open then and, like any push, not more than a day after its notification (§4,
> clarification), held in quiet hours and counted in the ceiling as usual, much as a push due in
> quiet hours waits for their end. If the window has closed by then, it isn't sent; that covers an
> occurrence that stays theirs only because nobody else can do it, which follows its on-miss
> policy. Its notification is in the list either way.
>
> **Coalescing** is for *your plan changed*, whose bursts come from changes to a published plan,
> since a head rearranging a draft tells nobody (§2, clarification): the first change to a member's
> plan in a household starts 5 minutes, and each change that reaches them within them joins the
> same notification. It counts the occurrences that changed for them over those 5 minutes, each
> once ("your plan changed: 3 tasks"): one taken from them and given back within them counts as
> nothing, and a notification that comes to nothing is dropped. It is in the list at once; its push
> goes out when the 5 minutes are over, and by e-mail it joins the next morning e-mail unless it
> needs the same day (§5, clarification). Swap notifications are never merged, since each asks or
> answers something of its own.
>
> **Priority within the ceiling:** a push that isn't a fixed-task reminder goes out only if enough
> of the day's 5 are left after it for the fixed-task reminders still to be pushed to the account
> that day, from any of its households; otherwise it stays in the list only.

> **Clarification (2026-12-23):** the push of a **fixed-task reminder** that was **due before quiet
> hours began** but hasn't gone out by then, as the worker looks once a minute or a try failed, may
> still go out until **10 minutes** after they begin, so "bin out tonight", due at the last minute
> before them, isn't lost. No other push goes out in quiet hours, even if it was due before, as this
> section has it. A reminder that the worker notices less than two minutes after it was due counts
> as due when it was; one noticed later, as due when it was noticed; and one whose member couldn't
> then ("I can't today"), as due when they can again. That has two consequences. After a longer
> interruption of the worker, a reminder first noticed in quiet hours waits until they end, so it
> can still come too late. And a fixed task given to someone in the first minute of quiet hours can
> still bring its push then.

> **Clarification (2026-12-23):** a fixed task's window can run into the **next plan week** and close
> early on its first day, so that quiet hours move its last reminder to the evening before. That
> reminder goes to whoever has the task then. If the new week's plan gives it to someone else, that
> member gets no reminder of it; it is in their plan.

### 5. Members without push

An adult member with no working push subscription (never allowed, not installed on iOS, or the
subscription expired) gets the rows marked **Fallback** in §2 that would have been pushed to them by
**e-mail instead**. Those e-mails, and the ones for categories the member chose to get by e-mail,
are combined:

- one **morning e-mail** with the day's reminders and any changes since the last one;
- an immediate e-mail only for a plan change or swap that needs an answer the same day.

The member can turn the fallback off. The app suggests enabling push (and, on iOS, installing to the
home screen) at the moments it would have helped, at most once a week.

> **Clarification (2026-10-13):** the **morning e-mail** comes once a day for each household, when
> the member's quiet hours end (07:30 by default) in the household's time zone, so it never comes
> before they would take a push (§4). It comes only when there is something in it: each
> notification from that household since the last one whose channel, or fallback, is e-mail (§3),
> in the order they came. It names the household and the day, says each notification in the same sentence as
> the list, and links to the household's list of notifications; nothing else from the household is
> in it (§6). A notification more than a day old by then is left out, like a push (§4,
> clarification). Children get none (§3). It goes to the address the account signs in with.
> Notifications with no e-mail of their own so far are all of this kind: none needs an answer the
> same day.

> **Clarification (2026-12-22):** for a member who gets fixed-task reminders by e-mail, the morning
> e-mail lists the **day's reminders** ahead of time: once each, with its window, every fixed task
> of theirs whose first reminder is due before the next morning e-mail from that household. The
> reminders themselves aren't e-mailed again; they are pushed if the member chose push too, and
> are in the list either way. A daily overview chosen by e-mail is part of the same e-mail (§2,
> clarification). An e-mail to a household's own members may name another member as the household
> shows them, "A former member" where that applies, as the list's sentence does, cut to a fixed
> length like a task's name (§6; [ADR-0017](0017-security-baseline.md) §5).
>
> Two kinds of notification **need the same day**, so each comes at once in an e-mail of its own to
> a member who gets it by e-mail: a **swap proposed** to them when an occurrence in it closes
> before the next morning e-mail from that household would come, which needs an answer; and a
> **plan change that gives them a fixed task** whose first reminder is due before that e-mail and
> wasn't in the last one, which needs doing. That is *your week's plan is published* for a plan
> published after the morning e-mail ([ADR-0004](0004-recurrence-schedules.md) §4), *your plan
> changed* once its 5 minutes are over (§4, clarification), and *your swap answered* when the trade
> it accepts gives them one. Such an e-mail says the notification's sentence, and the fixed task
> with its window. It counts toward the day's 5 like a push (§4, clarifications), and one
> notification counts once, pushed and e-mailed alike; not toward the limits on e-mails anyone can
> make us send to an address ([ADR-0017](0017-security-baseline.md) §5), which it can't be: it goes
> only to a member's own address, about their household. Beyond the 5, it waits for the morning
> e-mail, as does every other notification.

> **Clarification (2026-12-23):** a **same-day e-mail goes first**: it goes out as long as any of
> the day's 5 is left, without leaving room for the fixed-task reminders still to be pushed that
> day, since it comes only for what can't wait for the morning. This replaces the part of the
> clarification of 2026-12-22 that has it leave them room "like a push". It still counts toward the
> 5, so a reminder after it may find none left, and is then in the list only. Pushes keep their
> priority (§4, clarification): one that isn't a fixed-task reminder still leaves the reminders
> room.

> **Clarification (2026-12-23):** a swap's occurrence that closes **exactly when** the next morning
> e-mail would come counts as closing before it, so the swap needs the same day.

> **Clarification (2026-12-23):** the **morning e-mail** leaves out the fixed tasks whose first
> reminder is due while the member **can't** ("I can't today",
> [ADR-0005](0005-membership-and-availability.md) §3), as the push of a reminder waits then (§4,
> clarification). The first one after they can again lists those that are still theirs, open, and
> not past their window.

> **Clarification (2026-12-23):** no **same-day e-mail** about a task goes to a member who can't at
> that moment; its notification is in the app, and waits for the next morning e-mail.

### 6. Content

- Written in the **recipient's culture** ([ADR-0008](0008-tech-stack.md) §6), with times in the
  household's time zone, in plain language ([ADR-0011](0011-accessibility-and-responsive-baseline.md)
  §5). A recipient without an account gets an invitation in the household's language
  ([ADR-0016](0016-localisation.md) §2), and a sign-up's verification in the language they chose
  before signing in ([ADR-0012](0012-privacy-and-data-protection.md) §1).
- A push is short and says what to do and by when. It may name the task, since that is what makes it
  useful on a lock screen, and the member who acts with you (who proposed a swap, whose completion
  waits for approval), but **never** balances, burdens or anyone's misses.
- Tapping a push opens the exact task or change, where it can be completed or answered in one tap.
- **E-mails** have an accessible HTML part and a plain-text part, **no tracking pixels and no click
  tracking**, and a one-click unsubscribe (`List-Unsubscribe`) on everything that isn't mandatory.
- E-mails to a household's **own members** may name its tasks and the household: plain, escaped
  text, never turned into links, and cut to a fixed length. Anyone outside the household, such as an
  invitee, gets no text written by a member beyond who invited them to which household
  ([ADR-0017](0017-security-baseline.md) §5, clarification).

> **Clarification (2026-10-13):** a **push carries** what its notification says in the list and
> no more: a title naming the household it comes from, the notification's sentence in the
> recipient's language, and the page of the app it opens, such as the plan's. No IDs beyond that
> page's address, no data for the app to read, nothing a lock screen shouldn't show. It is
> encrypted for the browser (RFC 8291), so the push service sees only its size and when it is sent
> ([ADR-0012](0012-privacy-and-data-protection.md) §8). A push service keeps it for a device that
> is offline for at most a day; after that, the notification is still in the list.

> **Clarification (2026-10-14):** the **one-click unsubscribe** of an e-mail that isn't mandatory,
> so far only the morning e-mail (§5), is a link with a token of its own, in the e-mail and in its
> `List-Unsubscribe` header. The link opens a page that says what it does, where one button turns
> off **every e-mail choice** of the account, without signing in: *e-mail* becomes *only in the
> app*, *push and e-mail* becomes *push*, and the e-mail fallback (§5) goes off. Account and
> security e-mails keep coming (§2). Opening the link changes nothing by itself, since mail filters
> open links too. The settings page then shows the choices as they are, and each can be turned back
> on there. The header has no `List-Unsubscribe-Post` (RFC 8058): a mail app's one-click request
> comes from its own servers, without the app's origin, which the origin check on form actions
> refuses ([ADR-0017](0017-security-baseline.md) §4), so a mail app that offers to unsubscribe
> opens the page instead. The token's lifetime is in ADR-0017 §4, clarification.

### 7. Delivery

- A notification is a row, created **in the same transaction** as the change that causes it (a swap
  proposed, a plan published), so a change can never happen without its notification or the other way
  round.
- The **worker** delivers each notification per channel as a pg-boss job keyed on *(notification,
  channel)*, so a retry or restart never sends twice ([ADR-0008](0008-tech-stack.md) §10). Failed
  sends are retried with backoff; a push subscription the push service reports as gone is deleted.
- **Push** goes out through the guarded outbound client, and a subscription whose endpoint isn't one
  of the known push services is refused when it is saved
  ([ADR-0017](0017-security-baseline.md) §6).
- **Scheduled reminders** come from the same per-minute tick as drafting and publishing: a domain
  function lists the reminders due for each household, keyed on *(occurrence, reminder kind)*. Quiet
  hours, coalescing and the daily ceiling are applied there, as pure logic with the clock passed in,
  so they are unit-tested like the allocator.
- **E-mail** goes out over SMTP to an **EU-based transactional e-mail provider** under a processing
  agreement ([ADR-0012](0012-privacy-and-data-protection.md) §8), from our own domain with SPF, DKIM
  and DMARC. SMTP keeps the provider replaceable; which provider is chosen with the hosting ADR. A
  self-hosted instance uses its own SMTP server ([ADR-0021](0021-self-hosted-edition.md) §5).
- In-app notifications are kept **90 days**, then deleted.

> **Clarification (2026-10-13):** the in-app list is **per household**: each household has the
> member's own notifications from it, newest first, each a link to where it can be acted on, such as
> the plan. Nobody else sees them. A notification is stored as what happened and what it is about,
> such as a plan's week, never as text: it is written in the reader's language when it is shown
> (§6). One about a draft goes with the draft if the draft is removed, as for a week the household
> turns out to be away for ([ADR-0005](0005-membership-and-availability.md) §5). A daily job deletes
> those older than 90 days.

> **Clarification (2026-10-08):** **account e-mails** (a sign-up's verification, a password reset,
> security notices; §2) belong to no household, so their rows live in the `auth` schema
> ([ADR-0008](0008-tech-stack.md) §9, clarification) and go out through the same worker and
> pg-boss jobs. A job carries only its row's ID, and a row is deleted once its e-mail is sent. An
> e-mail with a **token link** gets its token from the worker as it sends, so only the token's hash
> is ever stored ([ADR-0017](0017-security-baseline.md) §4); the link's lifetime starts then, and a
> newer link for the same purpose replaces the older one. The limit on e-mails to one address
> ([ADR-0017](0017-security-baseline.md) §5, clarification) is counted when the row would be
> written: over it, no row is written.

> **Clarification (2026-10-13):** a **push subscription** belongs to the account and to the
> **session** of the device it was made on, and goes when that session ends: signing a device out,
> or every device, also stops its pushes ([ADR-0018](0018-household-safety.md) §2). Push is turned
> on per device on the notification settings page (§3, clarification); only that button asks the
> browser's permission, never the app on its own. A push goes to every subscription of the account,
> as one job per notification, so every device the member chose shows it. The **service worker**
> that receives it is our own, served by the app ([ADR-0008](0008-tech-stack.md) §7): it shows the
> push and, when tapped, opens its page. The VAPID keys come from the environment
> ([ADR-0017](0017-security-baseline.md) §7); an instance without them offers no push, and its
> members get e-mail as members without push do (§5).

> **Clarification (2026-12-25):** push on a device ends when the person signs out there, not when one
> session takes another's place for the same account in the same browser: by confirming it's you
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6), turning two-factor on or
> signing in again. It then goes on with the new session.

> **Clarification (2026-12-29):** the service worker is registered by **every page**, no longer only by
> turning push on, for the page without a connection ([ADR-0019](0019-live-updates-and-concurrent-edits.md)
> §7, clarification). That asks for no permission and makes no push subscription: push stays off
> until someone turns it on.

> **Clarification (2026-12-25):** a browser has one push subscription. On a device that several
> children use ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, clarification)
> push therefore works for **one child at a time**: whoever turned it on last. Their pushes keep coming
> while another child uses the device. The settings page says so there.

> **Clarification (2026-12-26):** push is offered on every browser and stays **off until someone turns
> it on**, per device. The push services of Apple, Google, Microsoft and Mozilla are American, and not
> all of them are covered by an EU decision. So the text above the button says through whom messages
> go, what that company sees, where the data can go and what the risk is, and the button says that the
> person **agrees**. The whole text is there before the button, not behind a link. When it changes in a
> way that matters, everyone is asked again.

### 8. Promotional communication: product news and offers

The platform needs a way to tell people about new features and about offers such as a discount on
the yearly Plus plan ([ADR-0013](0013-monetisation.md)). It gets one, kept apart from the chore
notifications so that neither spoils the other. It belongs to our hosted service: the operator
console that writes it lives in `householdr-cloud`, so a self-hosted instance has none of it
([ADR-0021](0021-self-hosted-edition.md) §1).

| Channel | What | Who | Consent |
|---|---|---|---|
| **What's new** (in-app) | New features and improvements, as a short entry in the app with a small "new" marker; read when the member chooses | Adults | None needed: it is part of the product, never pushed or e-mailed |
| **Offers** (in-app) | A Plus offer, shown in the household's plan settings and at most once as a dismissible banner | **Heads only**, the people who can buy ([ADR-0013](0013-monetisation.md) §1) | None needed; dismissing hides that offer for good |
| **Newsletter** (e-mail) | Product news and offers, **at most twice a month** | Adults who **opted in** | Explicit opt-in (below) |

Rules:

- **Consent is opt-in**: an unticked checkbox when an adult creates their account (the founding head
  in onboarding step 1, [ADR-0007](0007-onboarding.md) §2, clarification; an invitee on accepting)
  and in settings, separate from accepting the terms, with a plain description of what will be sent
  and how often. The consent is stored with when and the text shown, confirmed by a link in a first
  e-mail (double opt-in), and withdrawn with one click in any newsletter or in settings
  ([ADR-0012](0012-privacy-and-data-protection.md) §2).
- **Never to children**, in any channel, and never in a child's view on a shared device.
- **Never by push.** Push stays reserved for chores, so members keep trusting it.
- **Never mixed into transactional or chore messages**: a reminder or security e-mail never carries an
  offer.
- Promotional e-mail goes out on a **separate sending stream** (its own subdomain at the e-mail
  provider), so a spam complaint about a newsletter can't harm delivery of password resets and
  reminders.
- Offers are the same for everyone in a **segment** (for example: all Free households, all founding
  households, [ADR-0015](0015-feature-flags-and-experiments.md) §5); prices are never personalised per
  person.

## Alternatives considered

- **Push for everything, e-mail for nothing.** Simplest, but leaves out iPhone users who haven't
  installed the app, and security notices need a channel that doesn't depend on the device that might
  be compromised.
- **E-mail reminders by default for everyone.** Reaches everyone, but a daily stream of e-mails is
  ignored or filtered within a week; e-mail is the fallback, not the main channel.
- **SMS for time-critical reminders.** Reliable, but costs per message and requires phone numbers.
- **Native apps for reliable push.** Rejected in [ADR-0008](0008-tech-stack.md) §4; Web Push covers
  it on every platform once installed.
- **A hosted notification service** (OneSignal and similar). Convenient, but another processor seeing
  every member and message, for something the worker does in a few hundred lines.
- **Soft opt-in for newsletters** (e-mailing existing customers about similar products until they
  object, which the e-privacy rules allow). Legal, but an unsolicited newsletter in a family app feels
  like spam; explicit opt-in keeps the list small and willing.
- **Promotional push notifications.** The most effective channel for an offer, and the fastest way to
  get push turned off, after which reminders stop working too.
- **Reminding about misses or falling behind.** Effective pressure, but exactly the punishment the
  product avoids ([ADR-0002](0002-balance-ledger.md), [ADR-0006](0006-plan-lifecycle-and-completion.md)
  §5).
- **Fixed channels per message type**, only on or off. Simpler settings, but a member who wants
  some things by e-mail and others by push can't have it.
- **A time zone per account** for quiet hours. Right for the rare person whose households are in
  different zones, but one more thing to store and keep current; the sending household's zone is
  right for everyone else.
- **E-mails without task names.** The strictest reading of [ADR-0017](0017-security-baseline.md) §5,
  but a fallback e-mail that can't say what to do is no use; members already see the same names in
  the app.

## Consequences

- Every new feature that wants to notify someone adds a row to the catalogue (§2), with its default
  channels and whether members choose them; nothing notifies outside it.
- Preferences store a channel choice per category for each account, and delivery reads it for every
  notification.
- Quiet hours, coalescing and the ceiling make reminder timing a piece of domain logic with its own
  fixtures, including daylight-saving changes and windows that span midnight.
- A transactional e-mail provider is needed before the first release (sign-up already depends on it).
- [ADR-0012](0012-privacy-and-data-protection.md) lists newsletter consent (§2) and keeps in-app
  notifications 90 days (§5).
- "What's new" entries and offers need a small operator page to write and schedule them; they are
  translated like the rest of the product.

## Open questions

None.
