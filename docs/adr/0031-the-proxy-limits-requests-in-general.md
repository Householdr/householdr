# ADR-0031: The proxy limits requests in general

- **Status:** Accepted (2026-12-23, Jens)
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0017](0017-security-baseline.md) §5 (rate limits);
  [ADR-0021](0021-self-hosted-edition.md) (self-hosting)
- **Supersedes:** in [ADR-0017](0017-security-baseline.md) §5, that the app limits requests in
  general, per session and per IP address

## Context

ADR-0017 §5 asks for a limit on requests in general, per session and per IP address, and for a coarse
limit per IP address in the reverse proxy in front. The app would count every request in PostgreSQL,
so each one would cost a write, also the ones it refuses. The proxy stops them before they reach the
app.

## Decision

- **The reverse proxy limits requests in general**, per IP address, generous enough never to bother
  normal use. It counts an IPv6 address by its /64 prefix, as the app does (ADR-0017 §5).
- **The app doesn't.** It keeps its own limits on what the proxy can't tell apart: the other rows of
  ADR-0017 §5 and their clarifications.
- Whoever runs an instance sets up the proxy's limit. The self-hosting guide says so. An instance
  that anyone on the internet can reach has it before it opens.

## Alternatives considered

- **Count in the app as well**, as ADR-0017 §5 said. A write for every request, for little that the
  proxy's limit doesn't already do.
- **Count in the app's memory.** No writes, but each process would count for itself and forget at a
  restart.

## Consequences

- There is no limit per session. Someone signed in is limited by their address, like everyone else.
- People behind one address share its limit, so it has to be generous.
- An instance whose proxy has no such limit has none on requests in general.
