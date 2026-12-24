# ADR-0034: No household average of how hard tasks are

- **Status:** Accepted (2026-12-24, Jens)
- **Date:** 2026-12-24
- **Deciders:** Jens
- **Related:** [ADR-0003](0003-burden-estimation.md) §5 (who sees what),
  [ADR-0012](0012-privacy-and-data-protection.md) §3 (access matrix)
- **Supersedes:**
  - in [ADR-0003](0003-burden-estimation.md), Context and §5, the household average per task
  - in [ADR-0012](0012-privacy-and-data-protection.md), Context and §3, that heads see that average

## Context

Members answer how hard they find a task, and nobody else sees those answers. ADR-0003 would show heads
and members the household's average per task, once three members have answered, to help the head set
the task's baseline. A household is small, so an average rests on a few people's answers. The app
promises that those are theirs alone. The average was never built.

## Decision

- **Nobody sees an average** of how hard the members find a task, or another summary of their answers,
  whatever the number of members.
- The head sets a task's **baseline** as today, in the task's editor. Members' own answers still count
  for themselves.

A member's own order of tasks (ADR-0003 §5, clarification) stays as it is.

## Alternatives considered

- **A higher threshold than three.** Few households would ever reach it.
- **Words instead of figures**, such as "harder than expected". Still derived from a few answers, and
  one more thing to explain.

## Consequences

- A head who wonders whether a baseline fits asks the others.
- There is nothing to build or remove.
