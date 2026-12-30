# ADR-0050: Your own tasks without a connection

- **Status:** Draft
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0006](0006-plan-lifecycle-and-completion.md) §4 (completions);
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6–§7 (sessions, devices children share);
  [ADR-0012](0012-privacy-and-data-protection.md) §1 (what a browser keeps);
  [ADR-0014](0014-notifications-and-reminders.md) §7 (a choice per device);
  [ADR-0025](0025-public-api-and-connected-apps.md) §1 (your own tasks)
- **Supersedes, once accepted:** in [ADR-0008](0008-tech-stack.md) §7, that the plan seen offline is the
  whole plan, from the Cache API; in [ADR-0019](0019-live-updates-and-concurrent-edits.md) §7, that
  viewing the plan offline isn't part of it and that nothing of a completion is stored on the device, for
  a device with a copy (§1)

## Context

Without a connection, opening the app shows a page that says so (ADR-0019 §7). Someone in a cellar, on a
train or without mobile data can't look up what they have to do. A plan that was already open can be
ticked off, but only as long as it stays open: a phone that closes the app loses what wasn't sent.

ADR-0008 §7 asks for the plan offline. That means keeping something about a household on a device, where
we can't take it back while the device has no connection. So this keeps as little as is useful, for a
short time.

## Decision

### 1. A small copy, on a device where someone chose it

- On the account page, someone can turn on **"Keep my tasks on this device"**. It is off until they do.
  It is for that browser only. The text beside it says what is kept, and for how long. It also says that
  whoever can open this browser without a connection sees the tasks **without signing in**, also after the
  device was signed out from another one. The security page, where that is done, says the last part too.
- The choice belongs to the session, as push does, and goes with it. Confirming it's you keeps it, as does
  signing in again while the session still runs.
- Everyone with an account can choose it, children included: it holds only what is theirs, and goes to
  nobody else.
- It can't be on while a device holds the **sessions children left on it** ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md)
  §7), also for an adult who signs in there: without a connection the app
  can't ask who is using it, so it wouldn't know whose tasks to show. Adding a second child to a device
  turns it off, and the next page that opens removes the copy.

### 2. What is in it

**Your own tasks** in this week's published plan, in every household you belong to:

- the task's name, when it can be done, and whether it is still open or done by you;
- the order of the tasks on each day the copy can be shown on;
- the household's name, if you belong to more than one, and its time zone;
- the ids that are needed to mark a task done;
- when the copy was made, and until when it is shown;
- the id of the account it belongs to, so that it is never shown or sent for someone else. That is a random
  id, which names nobody and opens nothing.

As in the API, a task that someone else did for you is left out. The copy never has another member's name
or tasks, points, balances, why you got a task, a draft, or next week. A name that someone typed can hold
anything, as in the calendar.

Someone in two households, such as a child of parents who live apart, has both in one copy. Each household
is folded under its name, so that opening the page doesn't show both. Whoever holds the device can open
either, as in the app.

It is data only, in the browser's own storage. The service worker still keeps only files that are the same
for everyone, and no answer of the server.

### 3. When it is made, and when it goes

While the choice is on, the app fetches a new copy when it is opened, and when the plan is loaded again
after a change, at most once a minute.

**One rule for removing it:** any answer of our server that isn't a new copy for this session removes the
copy. Only no answer, or a failure of the server, keeps it. Once it was removed, nothing that was still on
its way, or another open tab, stores it again. What follows from that, and from the device itself:

| What happens | The copy |
|---|---|
| Signing out on the device | Goes at once, also without a connection, when the signing out itself has to be done again later, as now |
| Turning the choice off, or a second child on the device | Goes at once, or as the next page opens |
| The session ended elsewhere, a suspension, or the account was deleted on another device | Goes when the app is next opened with a connection |
| Someone else signs in | Goes, and they choose for themselves |
| Removed from a household, left it, or it is closed or paused | Its tasks are gone from the next copy |
| **3 days** after the copy was last updated, also when the device was connected but the app stayed closed, or the end of the plan week if that is sooner | Not shown any more, and erased when the app is next opened there, with or without a connection |
| The device's clock is before the moment the copy was made | Not shown |

We can't change or remove a copy while its device has no connection. That is why it holds only your own
tasks, and why it isn't shown after 3 days. The text beside the choice doesn't promise that it is gone by
then, as nothing runs on a device where the app isn't opened.

A browser may clear it sooner, for example to make room. Then the page says only that there is no
connection, and what wasn't sent has to be ticked again.

### 4. What you see

The **page without a connection** shows the copy, under "You're not connected". There is no new address,
and it works whichever page of the app is opened.

- It says **when it was made**: "Your tasks as they were on Tuesday at 18:20". Days are dates, never
  "today", as the copy may be from another day.
- Tasks are in the order the plan has on that day, open ones first. *Try again* stays.
- When there is **no copy to show**, as it is too old, isn't there yet or the clock is wrong, the page says
  one thing that is true each time: the tasks aren't shown now, the app shows them for 3 days after they
  were last updated and only until their week is over, and they are here once it was opened with a connection.
  If ticked tasks still wait, it says how many.
- Without a task this week, or without a plan, it says that there are none.
- What was done and waits for a head's approval says so, in the words of the plan (ADR-0006 §4). So does the
  message after sending it.
- What a task is called is shown as text, never as markup. A copy that this version of the page can't read
  counts as no copy.
- Without a copy it is the page of now, with one line: "You can keep your own tasks on this device. Turn
  that on in your account once you're connected."
- It keeps the look, the keyboard use and the sizes of every other page
  ([ADR-0011](0011-accessibility-and-responsive-baseline.md)). Without JavaScript there is no copy, and
  the account page says so instead of offering it.

### 5. Marking done without a connection

- A task in the copy can be ticked, for yourself only, and unticked until it is sent. It says **"Not sent
  yet"**, and that it counts once the app was opened with a connection before the week ends.
- What was ticked is kept beside the copy as ids only, without the time, so it is still there after the app
  was closed. That is also so for what is ticked on a plan that was open, if it is **their own task, done by
  them alone**: for those, the page no longer asks before it is closed. A task of someone else, or one done
  together, names others, so it stays in the memory of the open page, which still asks. On any other device
  everything stays as ADR-0019 §7 has it.
- The app sends it as soon as any of its pages opens with a connection, or is open when it comes back. It
  then says what was sent, and what couldn't be marked done and why.
- **Only what is still theirs**, as with their own tools (ADR-0025 §1). If the task went to someone else
  meanwhile, it isn't marked done, and the app says so. A tick of days ago never picks up a task.
- **The server decides.** Whose tick it is follows from the session alone. The account's id that is sent
  along can only make the server refuse it. It counts when it arrives, never when the phone says it
  was ticked, as a phone's clock can be wrong. After its week, the task is refused or counts in the week
  it was carried over into (ADR-0006 §4).
- **Sent twice**, the second changes nothing, as the task is done by then. The one case of ADR-0019 §7
  remains: if the first arrived without the app hearing so, and someone undid it before it was sent
  again, it is done again. It can be undone again while its week lasts.
- When the 3 days or the week are over, or the session ended, the names go and the ids stay. They are sent
  when **the same account** next opens the app there. For anyone else who signs in, they go. If nobody does,
  they go after their week, when they can't count any more.
- Signing out while something isn't sent asks first, as now.

### 6. Released like everything else

It is behind the release flag `offline-tasks` (CODE-20). With it off, the choice is gone and a device
removes its copy when the app is next opened with a connection. The code is loaded after a page has shown,
so it isn't part of the JavaScript a page loads first (UI-18).

## Alternatives considered

- **The whole plan, with everyone's tasks.** Closer to the page people know. But a device would then hold
  what others do and when, where most people want to know what they have to do themselves.
- **On for everyone.** Nobody would have to find it. But the app would store tasks on every computer
  someone signs in on, a borrowed one included, without being asked.
- **Keeping the pages themselves.** Less to build, but a page holds far more than the tasks, such as names,
  points and forms that no longer work.
- **Encrypting the copy.** The key would have to be on the same device, so it would only look safe. The lock
  of the phone protects it, as it does an open app.
- **A week, or as long as the session.** Covers a longer trip, but for longer the copy is wrong and can't
  be taken back.
- **Taking over the time of the tick.** Fairer to who ticks on Sunday evening and is connected on Monday,
  but a phone's clock can be wrong or set, and a week that was settled would have to be opened again.
- **Sending in the background, with the app closed.** Safari and Firefox don't have it.
- **A key for every completion**, so that the last case of §5 can't happen. The server would have to
  remember keys of what was undone, for something that is rare and easily put right.

## Consequences

- **New on the device** (ADR-0012 §1): the copy, only for who chose it. The privacy policy has to say so
  before it is released. **New with the account** (ADR-0012 §2): whether a session keeps a copy.
- One new request gives the copy. It has the same guard as every page and calls one use case, next to the
  one for the API.
- ADR-0008 §7 and ADR-0019 §7 get a line that points here once this is accepted.
- Tests with a browser that goes offline: every row of §3, a closed and reopened app, two people on one
  browser, and a clock that is wrong.
- What someone sees can be up to 3 days old. The page says from when it is, and the app is always right.

## Open questions

1. Only your own tasks (§2), or the plan of the whole household? Advice: only your own.
2. Off until someone turns it on for a device (§1), or on by itself? Advice: off until turned on, with the
   line on the page without a connection to find it.
3. How many days after the last update does it stop (§3)? Advice: 3.
