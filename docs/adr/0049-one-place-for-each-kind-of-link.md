# ADR-0049: One place for each kind of link

- **Status:** Accepted (2026-12-29, Jens)
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0008](0008-tech-stack.md) §5 (components and icons),
  [ADR-0011](0011-accessibility-and-responsive-baseline.md) (accessibility),
  [ADR-0018](0018-household-safety.md) §2 (leaving),
  [ADR-0046](0046-the-daily-overview-tells-what-can-wait.md) (what can wait),
  [ADR-0048](0048-the-look-of-the-app.md) (the look)
- **Supersedes:**
  - in [ADR-0004](0004-recurrence-schedules.md) §8, that a bar shows how due a task is (§4)
  - in [ADR-0006](0006-plan-lifecycle-and-completion.md) §3 (clarification of 2026-10-13), that
    one-off tasks are added on the tasks page and the plan page themselves (§1)
  - in [ADR-0007](0007-onboarding.md) §4 (clarification of 2026-12-23), that a head starts the
    comparison round of a child without an account from the household's page (§6), and in §5
    (clarification of 2026-12-23), that the walkthrough is reached from there (§6)
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3 (clarification of
    2026-12-23), that a head is proposed on the household's page (§6), and in §7 (clarification of
    2026-12-25), where a child finds who is on the device (§8)
  - in [ADR-0011](0011-accessibility-and-responsive-baseline.md) §2 (clarifications of 2026-12-26),
    that the menu is words only, on one line and always at the bottom of a phone's screen (§2), and
    that all of the reader's own tasks are open in the plan (§3)
  - in [ADR-0036](0036-a-household-of-one.md) §5, that the household's page has a form to add someone
    (§1)
  - in [ADR-0048](0048-the-look-of-the-app.md) §1, that red is only for what destroys something (§9),
    in §2, what is in a child's menu (§8), and in §3, that a page's title stands in a card (§1)

## Context

Most pages ended in a column of loose links: back to another page, something to add, a related page,
something to delete. They looked the same, so nothing said which was which. Pages below the four of the
menu didn't show where they belong. The forms to add something stood open under long lists, and each
task in the plan repeated the same few lines, so what to do today was hard to find.

## Decision

### 1. Three patterns

**A page header.** The title stands above the cards, with at most one main button beside it, and at most
one other. On the plan, the tasks and the household's page that button is **Add**:

| Page | What Add offers |
|---|---|
| Plan | Doing a task ahead, logging extra work, a one-off task |
| Tasks | Tasks from the catalogue, a task of their own, a one-off task |
| Household | An adult, a child |

- Each leads to a **page of its own** with the form. No add form stands open under a list any more.
- It offers only what the reader may do. With one choice the button leads straight there, and with none
  there is no button.
- On a narrow screen or with large text, the button goes under the title.

**A row that is a link.** A person, a task, a setting or a related page is a row in a card: an icon or
the person's initials, the name, at most a line of detail, and an arrow. The whole row is the link. A
row that opens in place has an arrow down. A row the reader can't open is no link and has no arrow.
Beside a row stands at most one button, only for something that waits, such as inviting someone.

**A breadcrumb** (§2).

A link in a sentence stays a link. An action, or the only way on, is a button.

### 2. Where you are

- Every page below the plan, the tasks, the balances and the household has a **breadcrumb** above its
  title, such as "Household › Settings". It replaces every "Back to …" link. On a phone it shows one
  step up: "‹ Household".
- It starts at the item of the menu. A page outside a household starts at the reader's household, or at
  their households if they have several.
- The page itself is its last part, as text: a link to it would reload the page and lose what was typed.
- The four pages of the menu have none, as the menu shows where they are. Nor do pages that go step by
  step, such as setting up and comparing tasks, signing in, and invitations.
- The **menu** has an icon above or beside each word, and marks the item a page belongs to on the pages
  below it too.
- With text so large that its four words don't fit on one line, the menu takes two rows and scrolls with
  the page, as it would otherwise cover too much of it.

### 3. The plan

- In this week's plan, the reader's open tasks stand in two groups: **Today** and **Later this week**.
  Today also has what is still open from earlier days, with its day, and what can be done any day, with
  the last day to do it: "By Sunday". What is **done** is folded, with how many.
- A task takes two short lines: its name, and when it is and the reader's own points. A checkbox stands
  in front of it. It opens in place for the **reason it went to them** and for doing it together, moving
  it and swapping it, one form at a time.
- The reason is still there for every task ([PRIN-10](../standards/principles.md)), in a draft and in
  other members' lists too, but one tap away.
- A task that was just marked done **stays where it is** until the page is opened again, with the undo
  and the question how hard it was. So nothing moves under a finger, and a mistake is easy to put right.
- Everyone else's tasks stay folded under their name, with how far they are. On paper everything is open,
  reasons too.
- When all is done, or there is nothing this week, the plan says so in a friendly sentence.

### 4. The tasks

- The list has a heading for each area: a table in a wide window, and rows of two lines in a narrow one.
  A task opens its own page. For someone who can't change it, it opens in place with all its details.
- How due a task is stands there in words, such as "1 day overdue", without a bar.
- A task's page has its name as the title. What it is, its area, how often it comes and how long it takes
  are open. The other settings are folded, each with **what it is set to now**.

### 5. The balances

- Each member has one line: a **bar** that goes left or right from the middle, the number with its sign,
  and the word "ahead" or "behind". The bar has one colour for everyone, never red: a balance isn't a
  mark ([PRIN-11](../standards/principles.md)).
- It opens for the weeks that made it, as a table. The bar adds nothing that the words don't say
  ([UI-15](../standards/ui.md)).

### 6. The household and its members

- The household's page has the members as rows, then the other pages as rows, and in a last card stepping
  down and leaving.
- A **member's page** has all that the reader may do for that member: correcting the profile, inviting
  them, proposing them as a head and withdrawing that, their usual days, linking an account, setting up
  a child's device, starting a child's comparison round, removing and deleting. A reader who may do
  nothing there has no link to it.
- Whoever is proposed as a head still answers on the household's page.
- How the app works is reached from the menu under the avatar
  ([ADR-0048](0048-the-look-of-the-app.md) §2) only.

### 7. The account

- The account page is a list of rows, each with what it is set to now. What is one field opens in place;
  the rest has its own page. Deleting the account comes last.

### 8. What is never hidden

These are never only in a menu or behind something folded, as people need them in a hurry, under stress,
or as a child:

- marking a task done, and the time of a task at a set time
- what waits for the reader: a swap, an approval, a draft to check, being asked as a head, and tasks
  nobody has
- that a completion isn't sent yet, or waits for approval
- errors: a folded part with an error in it is open
- stepping down and leaving the household, and on the page to leave, where to get help
- the full text of what someone agrees to, above the button that agrees

**A child with a managed account** finds "Who's using this device?" in the menu under the avatar, on
every page, and it stays in sight on the start page and the plan. It is there when others are on the
device too. Signing out isn't in that menu: it stays on the security page, with its warning, as
coming back takes a guardian ([ADR-0048](0048-the-look-of-the-app.md) §2).

### 9. The same everywhere

- Icons stand beside words, never instead of them. A person's initials always have the name beside them.
- **Red** is for removing and deleting, and for the button that confirms leaving. That button is solid
  red, with an outlined one beside it to cancel. The row that leads to leaving isn't red.
- Cards have one width. Buttons take the full width on a phone only.
- Checkboxes and radio buttons have the colours of the other fields, in every theme.
- What people read is at least 16 px at the default text size; only extras are smaller.
- A date has its year only when it would otherwise be unclear which year is meant.
- A page explains itself in one sentence at most. The rest is on the page on how the app works.

### 10. Without JavaScript, and with the keyboard

- Add, the rows that open and the folded settings are `<details>`, and all else is a link or a form. So
  all of this works before JavaScript arrives, or without it. JavaScript only adds closing a menu with
  <kbd>Esc</kbd> or a click beside it.
- What is folded is still sent with its form.
- Add opens a list of ordinary links, reached with <kbd>Tab</kbd>, not a menu with arrow keys. A screen
  reader hears whether it is open.
- The breadcrumb is a named landmark with an ordered list. Its arrows, and all icons, are hidden from
  screen readers.

## Alternatives considered

- **A "⋮" menu on each task and member.** It hides what can be done, and a screen reader hears a row of
  the same buttons. A page or a row that opens says more.
- **A breadcrumb on every page.** On the four pages of the menu it would repeat the menu.
- **The reason always in sight.** It explains the plan at once, but the same few sentences under each
  task made the plan long and what is for today hard to find.
- **Add forms at the end of the page.** One tap less for something people seldom do, for a longer page
  each time they come to look.
- **Balances as numbers only.** Bars make it easier to compare members. But everyone may see the balances
  already ([ADR-0002](0002-balance-ledger.md) §6), and minus and plus alone were hard to read.
- **A round "+" button over the page.** It covers what is under it and says less than "Add".

## Consequences

- Adding something, and reading why a task is yours, take one tap more.
- [UI-19](../standards/ui.md) says that Add may stand beside the title, as it isn't what people open a
  page for.
- New pages use the header, the row and the breadcrumb, never loose links under the content.
- The icons are the ones [ADR-0008](0008-tech-stack.md) §5 chose. Nothing else is added to the app's
  dependencies.
