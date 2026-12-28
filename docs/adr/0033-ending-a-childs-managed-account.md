# ADR-0033: Ending a child's managed account

- **Status:** Accepted (2026-12-24, Jens); that guardians can delete the account or change its birth
  date is superseded, while the child is taking it over, by
  [ADR-0043](0043-taking-an-account-over-takes-7-days.md) §5
- **Date:** 2026-12-24
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, §9, §10 (managed
  accounts, guardians, deleting), [ADR-0012](0012-privacy-and-data-protection.md) §5, §6 (inactive
  accounts, birth dates), [ADR-0014](0014-notifications-and-reminders.md) §2 (who is told what),
  [ADR-0018](0018-household-safety.md) §6 (separated parents),
  [ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md) (changes to a child's profile)
- **Supersedes:**
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10 and
    [ADR-0012](0012-privacy-and-data-protection.md) §7, that a guardian alone can delete a managed
    account
  - in [ADR-0012](0012-privacy-and-data-protection.md) §6 (clarification of 2026-10-08), for a managed
    account, that a guardian alone can change the birth date
  - in [ADR-0012](0012-privacy-and-data-protection.md) §5, for a guardian of a managed account that is
    in use, that an account without a sign-in for 24 months is deleted

## Context

A child's managed account can have two guardians, who may live apart. Every guardian already has a
say in a change to the child's profile (ADR-0029, with one exception), but ADR-0010 lets one of them
delete the child's account. And ADR-0012 deletes a guardian's account after 24 months without a
sign-in, even while their child uses the app every day and needs them to approve a new device.

## Decision

- **Every guardian agrees before a managed account is deleted.** One asks, the others agree in the app,
  and the last one to agree carries it out. No answer means no. A **sole guardian** deletes it at once.
  Changing the account's **birth date** goes the same way.
- **Every guardian of the account** has a say, also one who left a household: guarding an account
  doesn't depend on one (ADR-0018 §6). Who has to agree is looked at when it is carried out. A request
  lapses once the account is no longer managed.
- **Where a guardian can't answer**, such as while their account is suspended, the operator helps, on
  documented evidence (ADR-0018 §6), as for a profile.
- **A guardian of a managed account in use is never inactive.** In use means that it was used in the
  last 24 months. Their own account is neither warned nor deleted under ADR-0012 §5.
- **A managed account that isn't used for 24 months is inactive** like any other. It has no mailbox, so
  the warning goes to each of its guardians, by e-mail and without the child's name, and it is deleted
  30 days later, without a request, unless the child uses it. Without a guardian, as at 18 before it
  has an address of its own (ADR-0010 §7), there is nobody to warn, so it isn't deleted this way.

What a deletion leaves behind stays as ADR-0010 §10 says: the child's profile stays in each household,
with its history. A child who has taken over their account decides about it alone.

## Alternatives considered

- **Any guardian deletes it, and the others are told.** Simpler, but by then it has happened.
- **Delete an inactive guardian unless they are the only one.** A rule with an exception to explain, to
  save an account that costs nothing to keep.

## Consequences

- A managed account has one guardian until a co-guardian can be invited (ADR-0010 §9), so until then
  deleting it takes one person. The request and its answers are built with those invitations.
- A guardian who no longer consents and can't delete the account asks the operator (ADR-0018 §6).
- An unused account without a guardian stays until the operator deletes it by hand.
- The day a managed account was last used now also counts for its guardians. It is shown to nobody
  (ADR-0012 §2).
