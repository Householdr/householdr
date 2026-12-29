# ADR-0048: The look of the app

- **Status:** Accepted (2026-12-29, Jens); in §1, that red is only for what destroys something and for
  what went wrong, in §2, what is in a child's menu, and in §3, that a page's title stands in a card,
  are superseded by [ADR-0049](0049-one-place-for-each-kind-of-link.md) §9, §8 and §1 (2026-12-29)
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0008](0008-tech-stack.md) §5 (the design tokens),
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §2 and §6 (signing in and out),
  [ADR-0011](0011-accessibility-and-responsive-baseline.md) §2 to §4 (layout, themes and contrast),
  [ADR-0016](0016-localisation.md) §2 (choosing a language)
- **Supersedes:** in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6 (clarification
  of 2026-12-25), that every page that needs a sign-in ends with a button to sign out

## Context

The app had neutral colours, no logo, and pages whose text stood loose on an empty background. Signing
in asked for everything at once, and signing out stood under every page. The first people to try it
found it bare and missed where they were.

## Decision

### 1. Logo and colours

- **The logo** is a house with an H in it, with the app's name. It has a lighter version for the dark
  theme. In a contrast theme it takes the colour of the text.
- **Navy is the primary colour and teal the secondary**, both from the logo; in the dark theme a light
  teal is the primary. Links have a darker teal, as the logo's is too light for text. Red is only for
  what destroys something and for what went wrong. Colour is never the only signal (UI-9).
- The colours are the values of the design tokens. Every pair meets the contrast of
  [ADR-0011](0011-accessibility-and-responsive-baseline.md) §4 in every theme, on the page and on a
  card.
- The browser's tab, the home screen and the browser's own bar have the logo and its colours too.

### 2. A bar at the top

- Every page has a bar at the top, with the logo on the left, which leads to the start page.
- **Signed out**, it has the choice of language on the right.
- **Signed in**, it has a round **avatar** with the person's initials there. There are no photos to
  upload. It opens a menu with their name, their account, security, how the app works and **signing
  out**, which no longer stands under the pages.
- A child with a managed account still signs out on the security page only, as coming back takes a
  guardian ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, clarification). An
  adult on a device that children use too still reads there that the children stay on it.
- It works without JavaScript, with the keyboard and with a screen reader. The menu of a household's
  pages ([ADR-0011](0011-accessibility-and-responsive-baseline.md) §2) stays where it is.

> **Clarification (2026-12-29):** while a child without an account answers their first round on a head's
> device ([ADR-0007](0007-onboarding.md) §4), the bar has only the logo, which leads nowhere there.

### 3. Cards

- Pages have a tinted background, and what is on them stands in **cards**, at most as wide as reads
  well. A page about one thing is one card; a page with several parts has a card for each. A card is
  never inside another card.

> **Clarification (2026-12-29):** in a wide window a household's menu and page stand in the middle
> together, and every page there is equally wide.

### 4. Signing in in two steps

- Signing in and signing up ask for the **e-mail address first**, then for the password.
- The second step looks the same whether or not an account has that address, so it tells nobody who
  has one. The address is never in the page's address. Password managers and passkeys keep working
  (UI-14), and there is a way back to change the address.

## Alternatives considered

- **One version of the logo for every background.** It would be paler on white than the logo is, and
  darker than needed on black.
- **Photos as avatars.** More personal data to keep, and to check what is in them, for little gain in
  a household.
- **Signing out under every page.** It was easy to find, but took a place on each page for what people
  seldom do.

## Consequences

- New pages use the shared card and the design tokens, never colours of their own.
- Signing in takes one step more for whoever types their password; a passkey still takes one.
- The app's e-mails can use the same colours and logo.
