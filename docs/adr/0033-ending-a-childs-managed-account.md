# ADR-0033: Ending a child's managed account

- **Status:** Accepted (2026-12-24, Jens)
- **Date:** 2026-12-24
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, §9, §10 (managed
  accounts, guardians, deleting), [ADR-0012](0012-privacy-and-data-protection.md) §5 (inactive
  accounts), [ADR-0018](0018-household-safety.md) §6 (separated parents),
  [ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md) (changes to a child's profile)
- **Supersedes:**
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10, that a guardian alone can
    delete a managed account
  - in [ADR-0012](0012-privacy-and-data-protection.md) §5, for a guardian of a managed account that is
    in use, that an account without a sign-in for 24 months is deleted

## Context

A child's managed account can have two guardians, who may live apart. Every guardian already has a say
in a change to the child's profile (ADR-0029), but ADR-0010 lets one of them delete the child's account.
And ADR-0012 deletes a guardian's account after 24 months without a sign-in, even while their child
uses the app every day and needs them to approve a new device.

## Decision

- **Every guardian agrees before a managed account is deleted.** One asks, the others agree in the app,
  and the last one to agree carries it out. No answer means no. A **sole guardian** deletes it at once.
  Changing the account's **birth date** goes the same way, as it does for a profile (ADR-0029).
- **Where a guardian can't answer**, the operator helps, on documented evidence (ADR-0018 §6), as for a
  profile.
- **A guardian of a managed account in use is never inactive.** In use means that it was used in the
  last 24 months. Their own account is neither warned nor deleted under ADR-0012 §5.
- **A managed account that isn't used for 24 months is inactive** like any other. It has no mailbox, so
  the warning goes to its guardians, and it is deleted 30 days later unless the child uses it. This
  needs nobody's agreement.

What a deletion leaves behind stays as ADR-0010 §10 says: the child's profile stays in each household,
with its history. So does what a child decides about an account of their **own**.

## Alternatives considered

- **Any guardian deletes it, and the others are told.** Simpler, but by then it has happened.
- **Delete an inactive guardian unless they are the only one.** A rule with an exception to explain, to
  save an account that costs nothing to keep.

## Consequences

- A managed account has one guardian until a co-guardian can be invited (ADR-0010 §9), so until then
  deleting it takes one person. The request and its answers are built with those invitations.
- A guardian who no longer consents needn't wait for the others: they can sign out the child's devices,
  and step down once there is another guardian.
- The day a managed account was last used now also counts for its guardians. It is shown to nobody
  (ADR-0012 §2).
