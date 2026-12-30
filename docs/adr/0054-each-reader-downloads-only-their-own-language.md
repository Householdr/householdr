# ADR-0054: Each reader downloads only their own language

- **Status:** Accepted (2026-12-30, Jens)
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0011](0011-accessibility-and-responsive-baseline.md) (§7: at most 100,000 bytes of
  JavaScript per route), [ADR-0016](0016-localisation.md) (the languages),
  [ADR-0008](0008-tech-stack.md) (§6: messages compiled into the app),
  [ADR-0009](0009-development-workflow-and-releases.md) (§5: what a build makes),
  [ADR-0017](0017-security-baseline.md) (§4: the content security policy)

## Context

Every text of the app is compiled into the scripts of the pages that use it, in every language at once.
A reader of one language downloads the texts of the others too, and each language added makes every
page heavier. With French, two pages go over the budget of 100,000 bytes. Measured on production
builds, in bytes with brotli:

| Route | English and Dutch | With French | English only | Dutch only | French only |
|---|--:|--:|--:|--:|--:|
| `/security` | 94,081 | **100,782** | 87,554 | 88,615 | 89,264 |
| `/households/[household]/tasks/[task]` | 95,975 | **100,465** | 91,347 | 92,329 | 92,888 |
| `/households/[household]/plan` | 93,392 | 97,740 | 89,056 | 89,786 | 90,283 |
| `/households/[household]/tasks/new` | 89,753 | 93,385 | 85,982 | 86,763 | 87,228 |
| `/sign-in` | 71,759 | 73,360 | 70,007 | 70,357 | 70,612 |

The last three columns are from trying out the decision below, on the French draft.

Paraglide, which compiles the messages, has an experimental option for scripts per language. It doesn't
work with SvelteKit in the versions of today (Paraglide 3.5.1, SvelteKit 3.5.3), as its own
documentation says: SvelteKit runs the build itself and has no public way to make several sets of
scripts and choose between them. SvelteKit has no option of its own for it.

Nothing about this is visible to people, apart from pages that load a little sooner.

## Decision

### 1. One set of scripts per language

After the build of the browser's scripts, and before they are compressed, a small step of our own makes
a copy of them for each language, next to the originals: `/_app/immutable/nl/…` beside
`/_app/immutable/…`. In a copy, the language is filled in as a fixed value, and the texts of the other
languages, which can then never be reached, are removed by the minifier that Vite already brings. There
is no new dependency (CODE-22).

- A transform in the browser's build marks, in each compiled message, the place where it picks its
  language. The step fills in that mark.
- The minifier writes for the same browsers as the build (ADR-0011 §2), not for the newest.
- The copies import each other by relative addresses, so a page that starts in one language's scripts
  stays in them. The absolute addresses of scripts in the build's own code are changed too. Styles and
  other files aren't copied, and neither is the service worker: it has no texts, and stays one file at
  `/service-worker.js`.
- A name still changes whenever the script changes in any language, so everything under
  `/_app/immutable/` can be kept forever, as now. A change to the step itself, which those names don't
  show, also changes the name of the languages' folders.

### 2. The server points a page at its language's scripts

`localise`, the hook that already writes the language on the page (ADR-0016 §1), also puts the
language's folder in the addresses of the page's scripts. Choosing another language already loads the
whole page anew.

- The folder's name comes from the app's own list of languages, never from the text of a cookie or a
  header.
- Only the addresses SvelteKit writes are changed: in the tags that preload scripts and in the script
  that starts the app. What people wrote stays as it is, also when it looks like such an address.
- The scripts' nonces and the content security policy stay as they are, as the addresses are on the
  same origin.

### 3. The originals stay

The scripts with every language stay in the build and work as they do today: the mark, when nothing
filled it in, means "the page's language". So a page that for whatever reason points at them still
works, only heavier. `pnpm dev` and the unit tests have no step and no copies.

### 4. What fails when it breaks

The step depends on two things that aren't a public promise: the line with which Paraglide's compiled
messages pick their language, and the shape of the addresses SvelteKit writes in a page. So an update
that changes one has to fail in the pull request and not with readers:

- the build stops when a message doesn't have the line, when no script has the mark, or when a script
  still asks for one with every language;
- at its end, the build asks the server it just made for a page, and stops unless every script on it is
  in the folder of one language, and exists in the folder of each;
- the bundle check measures every page in every language, and the heaviest has to fit in the budget;
- an end-to-end test opens a page and the next one, and fails on any script from outside the language's
  folder, or with another language's text.

The step goes when Paraglide or SvelteKit can do this itself.

Tried out on the production image, with a release while a page is open and the old scripts gone: a page
open in Dutch loads the next one whole from the new release, in Dutch, as it does today. The service
worker still keeps and answers with its three files only, never a script.

## Alternatives considered

- **One file per language with all its texts**, loaded beside the scripts. Simple, but it no longer
  goes by page: a language's texts are 40,000 to 45,000 bytes, against a few thousand on a page now.
  Every page would go over the budget.
- **A file of texts per language and per page.** Smaller, but we would have to work out which texts a
  page needs, which the build does by itself now, and a missing one shows only when someone opens it.
- **A whole build per language**, each with its own server code. Without a step of ours, but it takes as
  many builds, and the server would have to run them side by side.
- **Raising the budget.** French fits in 102,000 bytes today, but the next language asks again, and the
  budget is there for old phones on mobile data (ADR-0011 §7).
- **Making the two pages lighter.** Worth doing at any time, but it buys room for one language on two
  pages and leaves everyone downloading texts they don't read.

## Consequences

- A page is lighter for everyone, also in English, and a new language costs the other readers nothing.
- The build has as many more sets of scripts as there are languages. With English and Dutch, the web
  app's image goes from 67.5 to 69.9 MB to download, and its build takes about 4 seconds longer.
- In the browser, a message is always in the page's language, also when code asks it for another one:
  the other texts aren't there. A text in another language comes from the server, as all do today.
- We own a small step at a place where two libraries meet, and updating them can mean updating it (§4).
- The bundle check amends [ADR-0011](0011-accessibility-and-responsive-baseline.md) §7: the budget counts
  for a page in each language.
