# ADR-0042: A task's dates from a calendar file

- **Status:** Accepted (2026-12-28, Jens)
- **Date:** 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0004](0004-recurrence-schedules.md) §1, §2 and "Future: calendar import";
  [ADR-0012](0012-privacy-and-data-protection.md) (personal data);
  [ADR-0013](0013-monetisation.md) §2 (calendar import, draft);
  [ADR-0017](0017-security-baseline.md) §3, §6 (input, outbound requests)
- **Supersedes:** in [ADR-0004](0004-recurrence-schedules.md) §3 (clarification of 2026-10-13), that a
  schedule has at most 50 extra dates: it is 120 (§2). Its "Future: calendar import" is decided here,
  for a file

## Context

Waste collection moves around public holidays, and each year brings a new calendar. A head can enter the
rule and the exceptions by hand (ADR-0004 §3), but has to find every shifted date.

ADR-0004 left room for a calendar as the source of the dates. That can be an address the app keeps
fetching, or a file someone adds once a year. What Belgian and Dutch households can get differs. This is
from a short search on the web, not tried with real homes:

| Where | What we found |
|---|---|
| Limburg.net (Belgium) | Offers its calendar for a digital agenda, as an `.ics` file among others |
| Recycle! (most of Belgium) | Had an export to a calendar; users report that it was removed |
| Dutch municipalities | It differs. Nijmegen says you can import its calendar into your own; others have an app, a page or a PDF |
| Addresses that keep up to date | We found them only from volunteers and third parties, none clearly from a collector |

So some households can get a file, and an address that a collector maintains seems rare.

## Decision

### 1. A head adds a file, and picks what belongs to the task

- The advanced editor of a task gets **"Take the dates from a calendar file"**, for an `.ics` file.
- The app lists the different titles in it, each with its number of dates from today on and the first
  one: "PMD, 26 dates, first on 5 January". The head ticks those that are this task, and saves.
- **Only the dates are kept**, as the task's extra dates (ADR-0004 §2). The file, its titles and
  anything else in it are not stored or logged.
- The dates **replace** the task's rules, extra dates and exceptions. From then on it is a schedule like
  any other: a head can add or remove a date by hand.
- "Put the bin out" and "bring the bin in" already share one schedule (ADR-0004 §1), so one file does
  for both. Times stay the task's own: the file only says on which day.
- In words, a schedule with more than ten extra dates says how many and until when, instead of naming
  each: "on 26 dates, up to 21 December 2027".
- **It is part of the public core, free for every household**, as a small part of the task editor. An
  address that is kept up to date can still be Plus (ADR-0013 §2).

### 2. What is accepted

- At most 500 KB and 1,000 entries. A file that is too large or can't be read is refused with a plain
  message, and nothing changes.
- Dates from today up to two years on, at most **120** for one task. That covers a weekly collection
  for two years. A schedule can then have 120 extra dates however they came, so that a head can still
  add one by hand; dates to leave out stay at 50.
- An entry with a time counts for its day in the household's time zone. One that lasts several days
  counts for its first day. A cancelled entry doesn't count, and the same title on the same day counts
  once.
- An entry that repeats by a rule is left out, and the page says so: the editor can make that rule
  itself. It says too how many entries have no date it can read.
- The file is read in the request that sends it, within these limits. That only the worker reads
  calendars (ADR-0017 §6) is about those we fetch from an address.

### 3. When the dates run out

A schedule of dates only just stops. So from **four weeks before its last date**, heads see on the plan
page: "'Put the PMD bin out' has no dates after 29 December", with a link to the task. It goes when
there are new dates, and there is no notification. This holds for every schedule without a rule, also
one made by hand.

## Alternatives considered

- **An address that the app keeps fetching.** Shifts would arrive by themselves. But we found no
  collector that clearly offers one, and it needs a job, a choice for when the address fails or its
  titles change, and a way to tell heads. The guarded client for it exists (ADR-0017 §6). If
  households turn out to have such addresses, it gets its own ADR and uses §1 for choosing the titles.
- **Reading the collectors' own services.** Covers most homes, but there is one for each collector, they
  aren't meant for others and change without notice, and they need the home's address.
- **Only the editor, as now.** Works, and stays for whoever has no file. Each shifted date is typed by
  hand.
- **Creating the tasks from the file.** Quicker for four bins, but it has to guess durations and times.
  The catalogue has those tasks already.

## Consequences

- No new personal data, no new third party, and no request to an address someone typed.
- Whoever has no file gains nothing. The page doesn't promise one: it says that some collectors offer it.
- A shift the collector announces later is still changed by hand, or with a new file.
- The parser reads what a stranger may have written: it is small, has the limits of §2 and gets tests
  with broken files. No new dependency, as only days and titles are read.
- The table of ADR-0013 lists it as free.
- Two pull requests behind a release flag: reading a file and choosing the titles, then the notice of §3.
