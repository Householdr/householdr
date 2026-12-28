# ADR-0041: Your own tasks in your calendar

- **Status:** Draft
- **Date:** 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0004](0004-recurrence-schedules.md) §4 and
  [ADR-0038](0038-tasks-that-come-several-times-a-week.md) (when a task can be done);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6 (recent sign-in);
  [ADR-0012](0012-privacy-and-data-protection.md) (personal data);
  [ADR-0013](0013-monetisation.md) §2 (calendar export, draft);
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
household you belong to.

| Task | In the calendar |
|---|---|
| At set times | From the start to the end of its window |
| Several times a week | All day, on the days each time is for (ADR-0038) |
| Any time that week | Together, as one all-day entry for the week: "4 tasks for this week", with their names in it |

- An entry has the task's name, and the household's if you belong to more than one. It never has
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
  signed out**: by you, by a recovery, or by a suspension. Deleting the account deletes it.
- An address that ended gives the same "not found" as one that never existed.
- Logs never contain it, as with other links. Fetching it doesn't count as using the account.

### 3. Who can have one

Accounts of people **18 or older**, as [ADR-0025](0025-public-api-and-connected-apps.md) §3 proposes for
connected apps. A calendar service gets the names and times of the tasks, and we don't send a child's
data to one.

The page says it before the address is made: the calendar service you choose will know these tasks, and
anyone with the address can read them.

### 4. Changes show up late

The calendar app decides when it fetches. Microsoft says about every 3 hours for a personal account and
6 for a work account, and sometimes more than a day. Apple lets you choose on a Mac. Google gives no
figure. The page says that a swap can take a day to show, and that the app is always right.

## Alternatives considered

- **Connecting to the calendar service itself.** Changes show at once, but we would hold access to
  people's calendars and need an agreement with each service.
- **A file to download.** No secret address, but it is out of date after the first swap.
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
- No new dependency: the format is text with a few fixed rules.
- Two pull requests behind a release flag: the address and what it shows, then the page and the e-mail.

## Open questions

1. **Where does the code live, given that ADR-0013 calls this a Plus feature?** Proposed: in the public
   core, for every household. It is a member's own data in their own tool, which is why ADR-0025 keeps
   the API free too. The Plus table of ADR-0013 then loses this row.
2. **Task names, or only "3 tasks"?** Proposed: names. Without them the calendar says too little to be
   useful, and the page says who will know them.
3. **From 18, or from the age at which a child has an account of their own?** Proposed: 18.
