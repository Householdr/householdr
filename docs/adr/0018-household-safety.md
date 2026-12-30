# ADR-0018: Safety inside the household

- **Status:** Accepted; in §6, for a child's profile without an account, that leaving a household
  changes nothing for a guardian is superseded by
  [ADR-0029](0029-guardians-approve-changes-to-a-childs-profile.md); in §8 (clarification of
  2026-12-22), that an account is closed when the person is invited again and that a paused
  household isn't closed, and in §2, for 7 days after a recovery with a code, what can be done at
  once, are superseded by [ADR-0030](0030-recovery-codes-for-every-account.md); in §2 (clarification
  of 2026-10-14) and §8, that leaving sends nothing to the household, when it closes the household,
  is superseded by [ADR-0035](0035-members-are-told-when-their-household-closes.md); in §8
  (clarification of 2026-12-23), that nothing is sent to a suspended account, for one suspended for
  misuse, is superseded by [ADR-0039](0039-what-our-policies-promise.md) §4; in §6, that guardians
  step back at once when a child takes their account over is superseded by
  [ADR-0043](0043-taking-an-account-over-takes-7-days.md); in §6, that a guardian sees only what their
  own role in the household allows is superseded, for a swap offered to their child, by
  [ADR-0047](0047-a-guardian-answers-a-swap-for-their-child.md) §1
- **Date:** 2026-10-04
- **Deciders:** Jens
- **Related:** [ADR-0001](0001-domain-model-and-weekly-allocation.md) §2 (roles),
  [ADR-0005](0005-membership-and-availability.md) (availability, leaving),
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) (guardians, devices),
  [ADR-0012](0012-privacy-and-data-protection.md) (visibility, deletion),
  [ADR-0017](0017-security-baseline.md) (security)

## Context

Security ([ADR-0017](0017-security-baseline.md)) protects households from outsiders. This ADR protects
members from each other.

Householdr records when people are home, what they did and when, and gives heads power over other
people's accounts. In a healthy household that is useful. In an unhealthy one it can be turned into a
tool for control: an abusive partner watching a spouse's whereabouts, a head locking another parent out
of their children's accounts, a separation turning the app into a battleground. Children, and adults
whose share is reduced because of illness or disability, are the most exposed.

The product can't judge relationships and shouldn't try. It can make sure that the app never adds to
someone's exposure, that power over others is limited and visible, and that anyone can get out quickly
and quietly.

## Decision

### 1. Principles

- **Every adult can always protect themselves alone**, without anyone's permission (§2).
- **Show whereabouts only as far as the plan needs** (§3).
- **Power over other adults is limited and visible** (§4, §5).
- **No surveillance features**, ever (§7).
- **Leaving is quick and quiet** (§2, §8).

### 2. What every adult member can always do alone

No head, guardian or co-member can prevent or undo these:

| Action | Notes |
|---|---|
| **Leave the household** at once | Heads see only that the membership ended, which they need for the plan. No reason is asked, and nothing else about the person is shared |
| **Appear as "Former member"** in the household's history | The choice of [ADR-0012](0012-privacy-and-data-protection.md) §6, also available after leaving or being removed |
| **Delete their account** | [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10 |
| **Download their data** | [ADR-0012](0012-privacy-and-data-protection.md) §6 |
| **See and sign out every session and device** of their account | Including devices someone else may have set up |
| **Change their own sign-in methods** | No one else can change another adult's e-mail address, password, passkeys or two-factor settings |
| **Set their own availability** | Without giving reasons ([ADR-0012](0012-privacy-and-data-protection.md) §2) |
| **Turn notifications off** | Except their own security e-mails |

A person who has left can only rejoin through a new invitation that they accept themselves.

This holds for the **last head** too. They are asked to name a successor, who can accept or decline
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3), but don't have to: without one,
the adult member **with an account** who has been in the household longest becomes head. They can act
as head once their account has two factors (ADR-0010 §3), and are asked to set that up at their next
sign-in. Profiles without an account are skipped. If no adult with an account remains, the household
is closed (and deleted as in [ADR-0012](0012-privacy-and-data-protection.md) §6); children's accounts
and guardianships are unaffected. The last such adult is warned before leaving that the household
will then be closed.

> **Clarification (2026-10-08):** time in the household counts from when the member's **profile**
> was created, however much later an account was linked to it ([ADR-0007](0007-onboarding.md) §1).
> Profiles created at the same moment are ordered by a fixed rule (their id), so the same household
> always gets the same successor.

> **Clarification (2026-10-13):** the leave flow asks how the household's history should show the
> person: as "Former member", which is chosen until they pick their name. The choice stays theirs
> after leaving or being removed, on their account's own pages; until they make it there, a member
> who was removed shows as "Former member".

> **Clarification (2026-10-14):** the **last head** leaves at once like anyone else, and the head
> role passes at that moment, so the household is never without a head and leaving waits for no
> one's answer. The leave page asks who becomes head: one of the adult members with an account, or
> no one in particular, which is chosen until they pick someone and leaves it to the rule above; the
> page names who that gives it to. A successor they **named** is asked on the household's page
> whether they take it on: accepting keeps it, declining makes them an adult member again and
> passes the role on by the same rule, without them. Someone who is the only adult with an account
> left can't decline it. Whoever becomes head by the rule isn't asked. A head without two factors
> is asked on the household's page to set them up, and acts as head once they have
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3). The role passing isn't
> logged, as leaving isn't (§8); everyone sees who the heads are (§7).
>
> With **no other adult with an account**, the leave page warns that leaving closes the household.
> It closes the moment they leave: nobody can open it any more, and nothing is planned or sent for
> it. Fourteen days later it is deleted like any deleted household
> ([ADR-0012](0012-privacy-and-data-protection.md) §6); with no head left, nobody can restore it.
> Children's accounts and guardianships stay as they are; the household no longer appears among
> their households.

> **Clarification (2026-12-23):** leaving **does what the leave page said**. When that no longer
> holds as they leave, because the household would now close, or no longer would, or someone else
> would become head by the rule, nothing happens yet and the page is shown again as it is now.
> Naming a successor goes through as long as that member can still become head.

> **Clarification (2026-12-22):** for the choice to stay theirs, a former member's record keeps
> **which account it was**. That gives the account no access to the household and no membership of
> it. It only lets the account's own pages list the households it has left, change how each one
> shows the person, and include them in *Download my data*
> ([ADR-0012](0012-privacy-and-data-protection.md) §6). The household sees nothing of the account
> through it: not its name, not its e-mail address, not whether it still exists, only the name or
> "Former member" the person chose. The link is removed when the account is
> deleted, which fixes the choice as it then is
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10, clarification), and goes
> with the household when it is deleted.

> **Clarification (2026-12-23):** when leaving **closes the household**, the leave page doesn't ask
> how its history should show the person: nobody can open it any more. They show as "Former member",
> as anyone does until they pick their name. It does ask when the other heads can still **restore**
> the household ([ADR-0012](0012-privacy-and-data-protection.md) §6, clarifications).

> **Clarification (2026-12-23):** nobody **in the household** can prevent or undo these. While the
> operator has **suspended** an account (§8), whatever the reason, the app refuses them to that
> account. Its holder can still ask the operator to leave a household, delete the account or get its
> data. The operator does it by hand once it is certain who asks, within the month of
> [ADR-0012](0012-privacy-and-data-protection.md) §6, and with commands that follow the app's own
> rules. This gives nobody the account, which
> [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) turned down.

> **Clarification (2026-12-23):** **deleting the account**
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10, clarification) does what its
> page said in the same way: when that no longer holds in one of the households, nothing happens yet
> in any of them and the page is shown again as it is now. That happens **at most twice**, so that
> nobody who keeps changing a household can keep someone from deleting their account. The second
> time the page says that deleting then goes through, even if something changes once more, and it
> does.

### 3. Whereabouts: no more than the plan needs

| Information | What others in the household see |
|---|---|
| **Availability** | That a member is away, as date ranges. Never a reason, place or detail. Only the member (and, for children and profiles without an account, heads) sees and edits it |
| **Completion times** | The **day** a task was done. Exact times only for the member's own completions, and for fixed-window tasks where the window is the point ("bin out before 07:00") |
| **Online status** | None: no "last seen", no "online now", no read receipts, no typing indicators |
| **Location** | Never collected. The approximate location of a sign-in (from its IP address) is shown **only to the account owner**, never to heads or guardians |

### 4. Limits on heads

Heads run the household; they don't run other adults.

- **For other adults, heads cannot**: edit their availability or report them unavailable, change or
  see their sign-in methods and sessions, approve devices for their account, see their burden answers
  ([ADR-0003](0003-burden-estimation.md) §5), or see exact completion times (§3).
- For **children** and **profiles without an account**, heads can edit availability and report them
  unavailable, since they can't always act for themselves. Burden answers and exact completion times
  stay private for children too (§3), and a child's sign-in methods, sessions and devices are for
  their guardians only (§6, [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7).
- **Heads cannot remove or demote another head**, or unlink their account
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §5). A head can only step down or
  leave themselves. Two heads who can't agree can each leave and start their own household; nobody
  can take the household, or the children's accounts, from the other. Deleting the household needs
  every head to agree ([ADR-0012](0012-privacy-and-data-protection.md) §6).
- **Shares are visible to heads and to the member themselves only**. Other members see balances,
  which already take shares into account, but not the share values, which could reveal illness or
  disability. Any head can change a share, their own included; the activity log shows that it
  changed (§5).

> **Clarification (2026-12-22):** a head **steps down** on the household's page. While another head
> remains, they become an adult member at once. As the household's **last** head, they name an
> adult member with an account as their successor, through the ordinary promotion
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3): the successor becomes head
> once they accept and their account meets the two-factor rule, and only then does the head who
> steps down become an adult member. The rule of §2 doesn't apply, since it could give the role
> straight back to them. With nobody to name, or nobody who accepts, they can't step down, and can
> still leave (§2, clarification). Stepping down asks them to confirm it is them if their sign-in
> isn't recent, as handing over the head role does
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §6). The successor becoming
> head is logged as making someone a head (§5). Stepping down while another head remains changes
> only their own role and isn't logged; everyone sees who the heads are (§7).

> **Clarification (2026-12-23):** the page for stepping down says that a head can then remove them
> or unlink their account. As with leaving (§2, clarification), stepping down does what the page
> said, or shows it again. When the last head asks someone else, that replaces the earlier question.

### 5. Power is visible

Actions that affect another member, or the whole household, are recorded in a **household activity
log**, visible to every member of the household, children included
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7):

- removing a member, making someone a head, unlinking an account from a profile (ADR-0010 §5),
  changing a share or constraint;
- reassigning someone's occurrence, logging a completion on someone else's behalf, undoing someone
  else's completion, acting for a profile without an account;
- changing the household's name, time zone, language or country;
- ledger corrections ([ADR-0002](0002-balance-ledger.md) §7).

Entries say who did what to whom, never a value hidden from the reader: no share figures, no reasons.

> **Clarification (2026-10-08):** during onboarding ([ADR-0007](0007-onboarding.md) §2), what the
> founding head sets for other members before the household starts (shares, constraints, acting for a
> profile without an account) is recorded as one entry when it starts, listing what was set, with the
> same limits.

> **Clarification (2026-12-23):** a head **deleting a former member's profile**
> ([ADR-0012](0012-privacy-and-data-protection.md) §6, clarification) is logged as that, without
> saying whose it was.

> **Clarification (2026-10-09):** **picking up** someone else's occurrence
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §3) is logged too, like logging a completion on
> their behalf: it changes whose work it was. The entry at Start also lists the founding head's own
> share, if they set it before Start (§4; [ADR-0007](0007-onboarding.md) §2, clarification).

> **Clarification (2026-10-12):** entries call the reader **"you"**, whether they did it, it was done
> to them, or both ("You changed Sam's share", "Robin changed your share", "You changed your share"),
> also in the lists of the entry at Start. Someone acting on themselves isn't named twice ("Robin
> changed their share"). What an entry says happened is the same for every reader.

> **Clarification (2026-10-12):** a head **marking the household away** for a time
> ([ADR-0005](0005-membership-and-availability.md) §5), and removing such a time, is logged too, never
> its days: "Robin marked the household away". Like a change to the household's settings, it affects
> everyone, so it is logged before the household starts as well.

> **Clarification (2026-10-13):** **adding a one-off task**
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §3), and removing one, is logged too, with the
> task's name, which every member sees in the task list anyway: "Sam added a one-off task: Fix the
> shelf".

> **Clarification (2026-12-23):** making someone a head is logged once they accept, as done by the
> head who proposed them ("Robin made Alex head"), also before the household starts, as it affects
> everyone.

> **Clarification (2026-12-26):** a **constraint** ([ADR-0001](0001-domain-model-and-weekly-allocation.md)
> §3) that changes is logged with one entry for each member it changed for, a head's own included:
> "Robin changed which tasks Sam can get", never which task or what was set. A task's minimum age is
> about no one member and isn't logged, nor are the constraints that go when a member leaves or is
> removed. The entry at Start lists for whom constraints were set.

> **Clarification (2026-12-28):** the household's other settings are logged when a head changes them
> too: **when plans are drafted and published**, the **week start day**
> ([ADR-0006](0006-plan-lifecycle-and-completion.md) §1, §2) and the **rebalance rate**
> ([ADR-0002](0002-balance-ledger.md) §3). Like the name and the time zone, the entry says which
> setting changed, never to what: "Robin changed when the household's plans are made".

The log can't be edited or deleted by anyone in the household, and is kept as long as the ledger.
Members notice what is done in their name; disputes have a record.

### 6. Children and separated parents

- **Guardianship belongs to the child's account**, not to a household
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9). Leaving or losing a household
  never ends it.
- **No guardian can remove another.** A guardian can only step down themselves. Both parents usually
  keep parental responsibility after a separation; when a court has decided otherwise, the guardian
  asks the operator, who changes guardianship by hand on documented evidence, logged.
- **Each guardian can add the child to their own household.** That is how co-parenting works
  ([ADR-0005](0005-membership-and-availability.md) §1): the child has one account in two households.
- **Households stay sealed from each other**, also through a shared child. Guardianship covers the
  child's **account**: its devices, sessions, consent, notification preferences, recovery and
  deletion. In a household, a guardian sees only what their own role there allows, so nothing of a
  household they don't belong to: not its members, plans, balances or the child's availability or
  share there. The child's view of one household never shows the other.
- **Every guardian can sign out the child's devices**, and every guardian sees the full device list,
  so no device can be set up on a child's account behind another guardian's back.
- At the consent age, the child takes their account over and guardians step back
  ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7).

> **Clarification (2026-12-24):** the guardians of a child's account see each other's **names**, also
> without a household in common, so nobody guards a child unseen. They see no e-mail address, and no
> household they aren't in. Someone invited as a guardian sees only the child's name until they accept
> ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9).

### 7. Never built

These are excluded on purpose, however often they are requested:

- **Location** of members, live or historical.
- **Photo proof** of completed chores.
- **Monitoring** of what another member does in the app (screens visited, time spent).
- **Private notes or ratings** about a member, visible to some members and not to the person.
- **Comments on, or rankings of, members**: the balance is the only measure, and it is the same for
  everyone ([ADR-0002](0002-balance-ledger.md) §6).
- **Hidden roles**: everyone can see who the heads are.

### 8. Help when something is wrong

- The **leave household** flow and the help pages link discreetly to **support services** for domestic
  violence in the member's country (for example 1712 in Belgium, Veilig Thuis in the Netherlands, 3919
  in France), from a maintained list.

  > **Clarification (2026-10-13):** "the member's country" is the household's, which is all we know
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9). The leave page names its
  > service in one plain line, with its phone number and a link, without a heading or anything that
  > stands out on a shared screen. The maintained list is part of the code, starting with the three
  > above, and grows by pull request; a country without an entry shows none yet.

  > **Clarification (2026-12-30):** where a country has a service for each of its languages, the list
  > can have one for each, and the page names the one in the reader's language, still one line. In
  > Belgium, 1712 is the Flemish Community's line; who reads the app in French sees that of the French
  > Community, Écoute violences conjugales (0800 30 030). Any other reader sees the country's first.

- The security page explains what to do if someone else may have access: sign out all devices, change
  password, check passkeys and two-factor.
- **Leaving sends nothing to the household** beyond the membership change heads need. No e-mail to
  other members.
- **Reporting misuse to us**: a member can report abuse of the platform (harassment through
  invitations, a stolen account). The operator can't see household content
  ([ADR-0012](0012-privacy-and-data-protection.md) §3) and doesn't mediate within households, but can
  suspend an account or a household in serious cases, with the reason logged.

  > **Clarification (2026-12-22):** **suspending an account that is a head** passes the head role
  > on as its leaving would (§2), for the role only. The operator suspends an account on evidence,
  > never on a report alone. In each household where the account is a head, it stays a member and
  > becomes an adult member, unless the household is paused (below). Where it was the last head,
  > the role passes by the rule of §2, and the new head acts once their account has two factors
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3). A suspended account can't
  > name a successor, and that rule passes over it while an adult with an account who isn't
  > suspended remains, whoever's leaving brings the rule into play. Once the account is an adult
  > member, a head can unlink it from its profile and invite the person to that profile again
  > (ADR-0010 §5, §8), and later propose them as head again (ADR-0010 §3). Where the role passes
  > this way, the activity log (§5) shows that it passed by the rule, naming no one as having done
  > it and saying nothing of the suspension, whose reason stays in the operator's log (§8, above).
  >
  > With **no other adult with an account who isn't suspended**, the household is **paused**, not
  > closed: the suspended account stays head, and nothing is planned or sent for it. The same holds
  > when a last head who isn't suspended leaves and every other adult with an account is
  > suspended: the longest-standing of them becomes head by §2's rule, and the household is paused.
  > A paused household resumes as soon as it has an adult with an account who isn't suspended; if
  > that isn't the head, the role passes to them by §2's rule, as at a suspension (above). If the
  > head's account is closed, §2's rule applies again, as for a last head leaving, and the
  > household closes if no adult with an account remains.
  >
  > **Guardianships** stay with the suspended account, which can't use them while it is suspended,
  > until the account is closed, as when the person is invited again (ADR-0010 §8). They then end
  > with it, as a deleted account's do (ADR-0010 §10, clarification). The child's other guardians
  > keep theirs. A change of guardianship on evidence follows the operator's process of §6.
  >
  > **Lifting the suspension of an account that is no longer head**: the operator gives the head
  > role back where the suspension proved unfounded or the owner recovered the account, and whoever
  > became head meanwhile stays head beside them. Otherwise the account stays an adult member, and a
  > head can propose it as head again (ADR-0010 §3).
  >
  > Suspension isn't built yet; this is the rule for when it is. Decided then: how a paused
  > household looks to its members, what happens to a week in progress, inactivity periods while
  > an account is suspended or a household paused, a child whose only guardian is suspended, how an
  > owner recovers a suspended account, what the leave and delete pages say when the role would go
  > to a suspended adult, and whether a suspended adult can be named as successor.

  > **Clarification (2026-12-22):** reports of misuse or of a taken account go to the instance's
  > **abuse contact**: an `ABUSE_CONTACT` setting, a `mailto:` or `https:` URI, like the security
  > contact of [ADR-0017](0017-security-baseline.md) §11 (`SECURITY_CONTACT`). Without it, they go
  > to the security contact. Where the app or one of its e-mails says how to report, it names that
  > contact; an instance with neither says to contact whoever runs it. A form for reports isn't
  > built.

  > **Clarification (2026-12-23):** what was left to decide about suspension.
  >
  > **The account.** Suspending it ends its sessions, and it can't sign in or be used until the
  > suspension is lifted. The open invitations it made are revoked, and its pending change of e-mail
  > address, its reset links and its data export stop working. Someone who signs in correctly reads
  > that the account is suspended and whom to contact: the abuse contact (above), under a neutral
  > label. Nobody else is told. Nothing is sent to the account while it is suspended
  > ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification).
  >
  > **The operator** suspends an account with a documented command. It first shows, in ids and counts,
  > who becomes head, which households pause and which children have no other guardian. The operator's
  > log ([ADR-0012](0012-privacy-and-data-protection.md) §2, §5, clarifications) keeps a reason from a
  > fixed list. The operator reviews every suspension each month. Suspending a whole **household**
  > isn't built.
  >
  > **Its households.** The person's chores stay in the plan, in later weeks too. A week in progress
  > goes on, unless the household is paused.
  >
  > **A paused household** has no adult who can open it. Children with an account see one page there,
  > which says that it is paused and whom to contact, without a reason. They keep what
  > [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §10 gives them. All of the
  > household's open invitations are revoked. A household that is closed for deletion stays closed
  > ([ADR-0012](0012-privacy-and-data-protection.md) §6) and doesn't show this page.
  >
  > From the moment it pauses, its days count as the household being away
  > ([ADR-0005](0005-membership-and-availability.md) §5), as those of a closed one do
  > ([ADR-0012](0012-privacy-and-data-protection.md) §6, clarification), without a head having
  > marked it and without an entry in the activity log. No balance changes for those days; the days
  > before them are settled as usual. Unlike in ADR-0005 §5, tasks that are open when it pauses and
  > whose time passes meanwhile also close as "away". A one-off task that rolls over goes back into
  > the pool for the next plan instead, with nothing owed for the pause. A plan that is already
  > published stays, and what is still open in it after the household resumes can be done. A week
  > without a published plan isn't planned any more: the next plan is for the first full week after
  > the household resumes.
  >
  > **Inactivity periods** ([ADR-0012](0012-privacy-and-data-protection.md) §5) stand still while an
  > account is suspended or a household is paused.
  >
  > **A child whose only guardian is suspended** keeps them as guardian, and nothing changes by
  > itself. The operator follows the process of §6.
  >
  > **Getting the account back.** The operator never changes an e-mail address or a way to sign in,
  > only lifts the suspension. Where the owner has to recover the account first, the suspension is
  > lifted without the head role, they recover the account as anyone does
  > ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §8), and then the operator
  > gives the head role back. Where the suspension proved unfounded, the role comes back at once. In
  > no other case does the operator give it back (22 December, above).
  >
  > Until then, the account can't act as head or use its guardianships, also where it is still the head
  > of a household that was paused. That household runs as with a head without two factors
  > (ADR-0010 §3). If the owner never recovers the account, the operator suspends it again. Deleting
  > an account is a separate step of the operator's.
  >
  > **Still to decide**, in an ADR of its own: how the only head of a paused household comes back when
  > they can't recover the account, what applies when that head is suspended for misuse, how long a
  > pause may last, and what accepting a new invitation does to the old account. Suspension isn't
  > built before that.
  >
  > **Leaving and deleting.** A suspended adult can't be named as successor, and the pages leave them
  > out of the names. Where only suspended adults with an account would remain, the pages say that the
  > household will be paused, without saying why.

  > **Clarification (2026-12-23):** suspension is built with as little as possible. This replaces what
  > the clarifications above say on five points.
  >
  > - **A pause isn't stored.** A household is paused while it has no adult with an account that isn't
  >   suspended. Lifting a suspension resumes it by itself.
  > - **The head role** isn't given back when a suspension is lifted. A head can propose the member
  >   again ([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3). In a household that
  >   was paused, the account is still head, and acts as one at once.
  > - **Tasks whose time passed during a pause** aren't closed as "away". They become unassigned as the
  >   household resumes, so nobody owes them, and then follow their on-miss policy like any other.
  > - **Invitations** don't record who made them. All open ones of a household are revoked when a
  >   suspension pauses it, and when the account was one of its heads. None works while it is paused.
  > - **The pages for leaving and deleting** say nothing special when the role would go to a suspended
  >   adult. That happens only when the last head leaves and no other adult can take over. The role
  >   can't be declined, or stepped down from, in favour of someone suspended.

  > **Clarification (2026-12-23):** the **operator's invitation** to the head of a paused household
  > ([ADR-0030](0030-recovery-codes-for-every-account.md) §4) is a link like any other, which works
  > while the household is paused. Accepting it ends the old account's link to the profile without an
  > entry in the activity log (§5), as nobody in the household did it. While a household is paused, no
  > other invitation to it works.

  > **Clarification (2026-12-23):** the operator's commands for suspending an account, lifting that,
  > inviting the head of a paused household again and closing one are built. This replaces "isn't
  > built yet" and "isn't built before that" in the clarifications above. What was still to decide
  > there is in [ADR-0030](0030-recovery-codes-for-every-account.md) §3 and §4. The commands of §2,
  > clarification, for someone who is suspended are built too. Suspending a whole household still
  > isn't.

## Alternatives considered

- **Heads as full administrators of other adults' accounts.** Simpler to explain, and it matches how
  some family apps work, but it hands one person control over another adult's access and data.
- **A head can remove another head.** Needed in a household where a co-head disappears, but a
  powerful tool in a separation. Leaving and starting a new household covers the rare legitimate case
  without the risk.
- **Showing exact completion times to everyone.** Slightly more informative, but it turns the history
  into a log of when each person was home.
- **No activity log**, to keep things simple. Without it, a head's changes to someone else's work or
  balance are invisible to that person.
- **Detecting abuse automatically.** We can't see household content, and guessing at relationships
  from usage would be both intrusive and unreliable.

## Consequences

- [ADR-0001](0001-domain-model-and-weekly-allocation.md) §2 is amended: heads edit availability only
  for children and profiles without an account, and can't remove or demote other heads.
- [ADR-0005](0005-membership-and-availability.md) §2–§3 are amended accordingly.
- [ADR-0012](0012-privacy-and-data-protection.md) §3 gains rows for shares, completion times and sign-in
  location.
- [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §9 is amended: guardians can't remove
  each other.
- The permission matrix ([ADR-0017](0017-security-baseline.md) §2) encodes all of §4, with tests for
  each limit.
- Changes of guardianship on court evidence are a manual operator process, which needs a short written
  procedure.
