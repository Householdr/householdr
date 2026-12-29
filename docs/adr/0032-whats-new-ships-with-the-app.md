# ADR-0032: What's new ships with the app

- **Status:** Accepted (2026-12-23, Jens)
- **Date:** 2026-12-23
- **Deciders:** Jens
- **Related:** [ADR-0012](0012-privacy-and-data-protection.md) §2, §5, §6 (what an account keeps);
  [ADR-0014](0014-notifications-and-reminders.md) §8 (offers and the newsletter, which stay);
  [ADR-0016](0016-localisation.md) §4 (maintained languages);
  [ADR-0021](0021-self-hosted-edition.md) (self-hosting)
- **Supersedes**, for *What's new* only:
  - in [ADR-0014](0014-notifications-and-reminders.md) §8, that it belongs to our hosted service and
    is written in the operator console, and in its consequences, the operator page to write and
    schedule entries
  - in [ADR-0015](0015-feature-flags-and-experiments.md), the consequence that the operator console
    has its entries
  - in [ADR-0016](0016-localisation.md) §7, that the operator console refuses an entry with a language
    missing

## Context

ADR-0014 §8 has the operator write *What's new* in a console of our hosted service. That is a page, a
store and a check on translations for a few short texts a year, and a self-hosted instance would have
no news of the features it gets. The app already has a place for its texts, with a check that none is
missing in a language.

## Decision

- **Entries ship with the app's releases.** Each has a number, a date, a title and a short plain text,
  written in every maintained language like every other text in the app. Self-hosted instances have
  them too.
- **Adults read them on one page**, newest first, linked from their household's page. A small "new"
  marker, with words for screen readers, stands at the link until they open the page.

  > **Clarification (2026-12-29):** the marker is a line of words under the link, the same for everyone,
  > as the links on the household's page are rows ([ADR-0049](0049-one-place-for-each-kind-of-link.md) §1).

- **The account keeps the number of the newest entry it has seen**, set when the page is opened. A new
  account starts at the newest entry there is, so old news is never new to it.
- **Without entries there is nothing**: no link, no marker, no page. So it needs no release flag, an
  exception to CODE-20.
- What stays from ADR-0014 §8: only for adults, never in a child's view, never pushed or e-mailed, read
  when the member chooses. Offers and the newsletter stay as they are there.

## Alternatives considered

- **The operator console**, as ADR-0014 §8 said. An entry could come at any time, but it is more to
  build and run, and self-hosted instances would have none.
- **Remember in the browser what was seen.** Nothing stored on our side, but the marker would come back
  on every other device.
- **Compare an entry's date with the day the account was created.** An entry can reach an instance long
  after its date, so accounts made in between would miss it.

## Consequences

- An entry can only come with a release, and correcting one takes a release too.
- The number an account has seen is new account data: it goes in the inventory of ADR-0012 §2 and in
  the account's export, and it is deleted with the account.
