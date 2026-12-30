# ADR-0039: What our policies promise, the product does

- **Status:** Accepted (2026-12-26, Jens); in §1, for a household of one, that a member sees the
  limits set for them is superseded by [ADR-0036](0036-a-household-of-one.md) §2; in §3, for the
  command that makes the operator's figures, when production data is opened is superseded by
  [ADR-0052](0052-insights-for-a-household-and-for-the-operator.md) §5 (2026-12-30)
- **Date:** 2026-12-26
- **Deciders:** Jens
- **Related:** [ADR-0012](0012-privacy-and-data-protection.md) §9 (the privacy policy);
  [ADR-0014](0014-notifications-and-reminders.md) §2 (the security e-mails);
  [ADR-0018](0018-household-safety.md) §5 (the activity log), §8 (suspending an account)
- **Supersedes:**
  - in [ADR-0001](0001-domain-model-and-weekly-allocation.md) §3, clarifications of 2026-10-13 and
    2026-12-23, and [ADR-0012](0012-privacy-and-data-protection.md) §6, clarification of 2026-12-22:
    that only heads see constraints in the app (§1); in [ADR-0002](0002-balance-ledger.md) §4 and §5,
    clarifications of 2026-12-23, that as the reason for their refusals, which stay as they are
  - in [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9: that whoever adds a child's
    profile consents to the child using the service (§2); the same in [ADR-0007](0007-onboarding.md) §2
  - in [ADR-0012](0012-privacy-and-data-protection.md) §2: the legal basis of what heads set, of a
    former member's records and of the consent records; in §3: when the operator opens data (§3)
  - in [ADR-0018](0018-household-safety.md) §8, clarification of 2026-12-23: that nothing is sent to a
    suspended account, for one suspended for misuse (§4)

## Context

Whoever runs Householdr for others publishes a privacy policy and terms of use. Writing ours showed
five places where earlier decisions say something we wouldn't want to promise. They are small, but the
texts and the product have to say the same.

## Decision

### 1. You see the limits set for you

- A member sees which tasks always or never go to them, or are allowed below the minimum age, read
  only. A child's guardian sees those of the child in a household they belong to, as with the share.
- Heads see everyone's, as before. Nobody else sees any: a refusal tells another member only that the
  task isn't for them, and the activity log says that a head changed something for someone, not what.
- The table of [ADR-0012](0012-privacy-and-data-protection.md) §3 gets a row for constraints, the same as
  the one for the share.

### 2. A profile for a child asks for parental responsibility, an account for consent

- Whoever adds a child, or turns a profile into a child's, confirms that they have parental
  responsibility and want that profile.
  The basis of a profile stays the legitimate interest of the household.
- Consent to the child using the app is asked when the child gets an account, as ADR-0010 §9 says.
- What was confirmed before keeps the text it was confirmed with.

### 3. Legal bases and the operator's access

- **Legitimate interest** (f) is the basis of what heads set or change for others (shares,
  constraints, corrections), of the activity log, and of what a former member did. For a profile
  without an account it is also the basis of the proof that its creator confirmed parental
  responsibility.
- The **operator** opens production data to solve a problem someone reported, for a security incident,
  to answer a request about someone's data, or to handle misuse. Every access is logged with its
  reason, as before.

### 4. Someone suspended for misuse hears why

- The app still sends nothing to a suspended account. Where the reason is **misuse**, the operator
  writes to its address by hand: what happened, which rule it is about, how long it lasts and how to
  object. The message doesn't say who reported it.
- Where an account was taken over or its owner lost access, nothing is sent, as before.

## Alternatives considered

- **Describe the product as it was.** Honest, but people then see what is set for them only in their
  download, and can't object to a suspension they don't understand.
- **An automatic e-mail at every suspension.** It would also reach whoever took an account over.

## Consequences

- Every instance's operator writes this message for misuse; `docs/self-hosting.md` says so.
- The legal texts of an instance are its operator's own. This ADR says what the product offers for them.
