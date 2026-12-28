# ADR-0041: Your own tasks in your calendar

- **Status:** Accepted (2026-12-28, Jens)
- **Date:** 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0004](0004-recurrence-schedules.md) §4 and
  [ADR-0038](0038-tasks-that-come-several-times-a-week.md) (when a task can be done);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6 (recent sign-in);
  [ADR-0012](0012-privacy-and-data-protection.md) (personal data);
  [ADR-0013](0013-monetisation.md) §2 (free and Plus, draft);
  [ADR-0014](0014-notifications-and-reminders.md) §2 (security e-mails);
  [ADR-0018](0018-household-safety.md) (safety);
  [ADR-0030](0030-recovery-codes-for-every-account.md) §2 (risky actions wait)
- **Supersedes:** in [ADR-0017](0017-security-baseline.md) §4, that a token in a link is single-use and
  short-lived, for this address only (§2)

## Context

Many people plan their week in Google, Apple or Outlook Calendar. Those can all follow a calendar at a
web address, which they fetch again by themselves. They can't sign in to it, so whoever has the address
can read it.

## Decision

### 1. One private address, with your own tasks only

An account can make **one address**, on its account page, and add it to any calendar app. It shows what
the plan page shows as **your** tasks, in the published plans of this week and the next, in every
household you belong to. It is part of the public core and free for every household: these are your own
tasks, in your own tool.

| Task | In the calendar |
|---|---|
| At set times | From the start to the end of its window |
| Several times a week | All day, on the days each time is for (ADR-0038) |
| Any time that week | Together, as one all-day entry for the week: "4 tasks for this week", with their names in it |

- An entry has the task's real name, and the household's if you belong to more than one. It never has
  another member's name, points, balances, why you got the task, or whether it is done.
- Names and words are in the account's language. Entries don't mark you as busy and have no alarms:
  reminders stay the app's.
- A draft plan isn't in it. A household you left, or that is closed or paused, is gone at the next fetch.
- It only reads. Nothing you change in your calendar comes back.

### 2. The address is a secret

- It holds a random token. We store only its **hash** and the day it was made, so the page shows the
  address once. Lost it? Make a new one, which ends the old one.
- Making one needs a sign-in in the last 10 minutes, and waits during the 7 days after a recovery with a
  code. The account gets a security e-mail about it, without the address.
- It works until you end it on that page. It also ends **whenever the account's other devices are all
  signed out**: by you, by turning two-factor on, by a recovery or its undoing, or by a suspension.
  Deleting the account deletes it.
  > **Clarification (2026-12-28):** that is signing out all other devices at once. Signing out one device,
  > also the last other one, leaves the address: someone who signs out an old laptop keeps their calendar.
  > So the security page offers "Sign out all other devices" as long as there is an address, and says that
  > it ends the address too. The security e-mail leads to ending it on the account page.
- An address that ended gives the same "not found" as one that never existed.
- Logs never contain it, as with other links. Fetching it doesn't count as using the account.

### 3. Who can have one

Accounts of people **18 or older**, as [ADR-0025](0025-public-api-and-connected-apps.md) §3 proposes for
connected apps. A calendar service gets the names and times of the tasks, and we don't send a child's
data to one. This is looked at on every fetch: the address of an account that turns out to be a child's
gives "not found" too.

> **Clarification (2026-12-28):** a managed account
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7) can have one once its person is
> 18 or older **and** has taken it over. Making an address sends a security e-mail (§2), which can't
> reach an account that has no e-mail address of its own yet.

The page says it before the address is made: the calendar service you choose will know these tasks, and
anyone with the address can read them.

> **Clarification (2026-12-28):** the page also says there that Google, Apple and Microsoft are American
> companies, that the tasks can go to the United States, and that we have no contract with the calendar
> service. The whole text is there before the button, not behind a link, and the button says that the
> person **agrees**, as for push ([ADR-0014](0014-notifications-and-reminders.md) §7, clarification).
> Nothing more is kept: the address exists only once someone agreed, with the day it was made.

### 4. Changes show up late

The calendar app decides when it fetches. Microsoft says about every 3 hours for a personal account and
6 for a work account, and sometimes more than a day. Apple lets you choose on a Mac. Google gives no
figure. The page says that a swap can take a day to show, and that the app is always right.

## Alternatives considered

- **Connecting to the calendar service itself.** Changes show at once, but we would hold access to
  people's calendars and need an agreement with each service.
- **A file to download.** No secret address, but it is out of date after the first swap.
- **Only "3 tasks", without names.** Tells the calendar service less, but then the calendar says too
  little to be useful.
- **An address for each household.** More to manage, for something you can read in one list.
- **Storing the address so that it can be shown again.** Handy for a second calendar, but whoever gets
  into the account or the database could copy it unseen.
- **An entry for each task that can be done any time.** Ten bars across every day of the week.

## Consequences

- **New personal data** (ADR-0012 §2): the hash and the day, account data on the basis of the contract,
  kept until the address ends. *Download my data* says that there is one and since when.
- ADR-0012 §8 gains the calendar service a member chooses. It fetches at the member's own request; we
  have no agreement with it.
- ADR-0014 §2 gains the security e-mail "a calendar address was made". SEC-7 gains the exception.
- Someone who knows your address also sees your tasks in a household you join later. If you have one, the
  leave page says so, and how to end it.
- The table of ADR-0013 lists it as free instead of Plus.
- No new dependency: the format is text with a few fixed rules.
- Two pull requests behind a release flag: the address and what it shows, then the page and the e-mail.
