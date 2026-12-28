# ADR-0045: No number on the app's icon

- **Status:** Accepted (2026-12-28, Jens)
- **Date:** 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0014](0014-notifications-and-reminders.md) §4 (the daily ceiling)
- **Supersedes:** in [ADR-0008](0008-tech-stack.md) §7, the row on the **Badging API**: the count of
  today's open tasks on the app icon

## Context

ADR-0008 would show the count of today's open tasks on the icon of the installed app. Only an open page
can keep that count right. Once the app is closed, yesterday's number stays, also when a new day began or
someone else did the task. The number was never built.

## Decision

**The app's icon shows no number.** What there is to do is in the plan and in the notifications each
member chooses ([ADR-0014](0014-notifications-and-reminders.md)).

## Alternatives considered

- **A push for every change**, which sets the number while the app is closed. Browsers expect each push
  to show a notification, so members would get one for every change.
- **A number that is right only when the app was last open.** A wrong number is worse than none.

## Consequences

- There is nothing to build or remove.
