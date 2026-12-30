# ADR-0052: Insights for a household, and for the operator

- **Status:** Accepted
- **Date:** 2026-12-30
- **Deciders:** Jens
- **Related:** [ADR-0003](0003-burden-estimation.md) §5, §6 (private answers),
  [ADR-0006](0006-plan-lifecycle-and-completion.md) §5 (a miss is never broadcast),
  [ADR-0013](0013-monetisation.md) (Free and Plus, a draft),
  [ADR-0018](0018-household-safety.md) §7 (what is never built),
  [ADR-0021](0021-self-hosted-edition.md) §5 (self-hosted instances),
  [ADR-0034](0034-no-household-average.md) (no household average),
  [ADR-0040](0040-fair-over-many-weeks.md) (balances)
- **Supersedes:**
  - in [ADR-0006](0006-plan-lifecycle-and-completion.md) §5, that a miss shows only in that member's
    balance: the household's own total of what got done shows it too, without saying whose (§1)
  - in [ADR-0012](0012-privacy-and-data-protection.md) §1, that usage figures come only from product
    events (§3); and in §2, for what §3 counts, the purpose and legal basis of household, membership
    and chore records (§5)
  - in [ADR-0039](0039-what-our-policies-promise.md) §3, when the operator opens production data, for
    the command of §3 only (§5)
  - in [ADR-0015](0015-feature-flags-and-experiments.md) §8, what "Help improve Householdr" switches
    off: the figures of §3 too (§5)

## Context

Two groups want to see more than one week's plan:

- A **household** wants to know where its time goes.
- The **operator**, who runs an instance, wants to know whether people keep using it, whether plans are
  followed, and whether the ready-made tasks fit, by country and by kind of task.

Earlier decisions set the limits. How hard someone finds a task is theirs alone (ADR-0003 §5,
ADR-0034). There are no rankings of members (ADR-0018 §7), and nobody is told what someone else missed
(ADR-0006 §5). The operator has no screen with household content (ADR-0012 §3).

Many households have two members. There, a total for the household can give the other person away: take
off your own part, and theirs is left.

## Decision

### 1. For a household: where the time goes

A page **Insights**, reached from the household's page, shows how much housework was **planned**, and
how much of it **got done**, in hours and minutes. It covers the last 12 finished weeks that had a
published plan:

- **an average week**, at the top: planned and done;
- **week by week**, the same for each of those weeks, closed until someone opens it;
- **per area**, over those weeks: planned only;
- **the tasks that take the most time**, over those weeks, up to ten: planned only.

Planned and done share **one bar in two parts**. The whole bar is what was planned: first the part that
is done, then the part that isn't. Both times stand beside it in words, and a legend names the two parts
once. Every week fills its own bar, so the bars don't compare weeks by length; the times do. The bars of
the areas and the tasks do compare by length. They have a colour of their own, as they say nothing about
what was done.

**Done** is the part of the planned work that is done, so it is never more than what was planned:

- Work done in a later week counts in the week it was planned for, whose total can still grow.
- What a head still has to approve ([ADR-0006](0006-plan-lifecycle-and-completion.md) §4) counts as not
  done until then.
- Extra work wasn't planned, so it isn't in it. The page says so. Nor is work that nobody had in the
  plan, or that someone did before the plan with it was made: those are neither planned nor done here.
- When a task is removed, what was still open in a finished week stays planned, and not done. What was
  open in the running week leaves its plan, so it is in neither.

A week that isn't over yet isn't shown.

It adds up the minutes set for each task that the published plans gave to someone. It uses the minutes
as they are set now, so changing a task's minutes changes earlier weeks too. The page says so. One-off
tasks count, and so does a task that was removed since, by its name, as its work was planned.

Work that is carried over to later weeks **counts once**, in the first week it was given to someone.
Counted in each week, it would look like more work than it is.

**Everyone in the household sees it**, children included, as they see the plan and the tasks. It is the
same for everyone, but starts for each with the week they joined in (§2). It is there in a household of
one too. Bars always come with their value as text
([ADR-0011](0011-accessibility-and-responsive-baseline.md)).

### 2. What the household page leaves out

The same rule holds for every household, whatever its size:

| Left out | Why |
|---|---|
| Anything per member | It would become a ranking. The balance stays the only measure |
| How much was done of one task or in one area | It points at whoever usually has them |
| Points | They hold how hard each member finds a task |
| Swaps | With two members, both know who gave the task away |
| Extra work | It says what someone did besides the plan |

So the page is about the **household as a whole**: it names nobody, and never says who did what.

In a household of two, someone can still work out the other's part: whoever did all of theirs knows that
the rest is the other's. The plan showed them that in the week itself, as every member sees who has which
task and whether it is done. A balance afterwards says who did more or less than their portion, but not
this. So for up to 12 weeks, this page tells the two **more than the rest of the app does**: how many
hours the other left undone, week by week.

That was chosen knowingly on 30 December 2026, as an exception to SEC-14 (never add to anyone's
exposure) and PRIN-11, after the two kinder choices for a household of two were turned down (see
Alternatives). A household wants to see whether its plan works, and every member may already see
everyone's completions and history (ADR-0012 §3). To keep it from becoming a reproach, the page gives no
judgement: no percentage, no colour for a good or a bad week, and no goal. "Not done" in the legend is
a plain fact about the household's work, in a quiet grey.

The plan page shows only this week and the next, so this page starts with the week the reader joined
in: when their profile was added, which can be before they had an account and could open those plans.
Whoever joined after some of its weeks reads that it shows the weeks since they joined.

A task that counts from when it was last done comes back later when it waits, so it is planned a
little less.

### 3. For the operator: figures over all households

The operator's commands (ADR-0018 §8) get one more: **`figures`**. It counts the last finished calendar
month, in UTC, or whole plan weeks that ended in it:

| Figure | What it says |
|---|---|
| Active households | In how many households two or more adults completed something |
| Staying power | Of the households whose 8th week after their first plan week ended in the month, the share where an adult completed something in that week |
| Plans followed | The share of planned tasks that were done in the week they were first planned for |
| Changed by hand | The share of planned tasks that were swapped, or that a head gave to someone |
| **Per country** | Active households, plans followed, and minutes planned per week |
| **Per ready-made task** | The share of households that have it, the minutes they set, how often it was planned where it was, and the share done |
| **Per area of the catalogue** | Minutes planned per week, and the share done |

- **Planned work counts once**, in the first week it was given to someone, as in §1. Unlike there, work
  done in a later week doesn't count as done, so a report doesn't change with the day it is made.
- **Each household counts once.** Its own figure is worked out first, and the command prints the middle
  one (the median), so a large household doesn't outweigh the others.
- **Only ready-made tasks** are named, by their name in the catalogue, also where a household renamed its
  copy, and an area by its name there too. A household's own tasks and areas are never named. Their
  minutes count only in the totals, as do those of one-off tasks.
- **A task that was removed** counts for the weeks it was planned in.
- **What is given to a child, or done by one, counts nowhere**, also when an adult did it with them. The
  app doesn't keep when someone turned 18, so their household then counts from the next full month. So
  does a household in which a child's profile was deleted, as what is left of it looks like an adult's.
  - Work that a child gave or took in a **swap** counts nowhere either.
  - Work a head moved from a child to an adult counts as the adult's: the app doesn't keep whose it was.
  - That a household **has** a ready-made task counts whoever does it. It says what is on their list.
- **Closed and paused households** aren't counted, nor those in setup.

Two limits are printed with the figures:

- Deleted households are gone, so staying power comes out **higher than it is**. Keeping a record of who
  left would mend that, and isn't worth it.
- *Changed by hand* includes changes to a draft: afterwards, they look the same as changes to a
  published plan.

**How hard people find tasks isn't in it**, not even as an average. The app promises that those answers
are for the person's own plans. ADR-0003 §6 asks for a separate yes and a privacy review first.

No product event is needed for any of this. Those of ADR-0015 §8 stay decided, and aren't built until
there is a question that these figures can't answer.

### 4. No figure about a few households

- A figure is printed only when it rests on **at least 10 households**: those it is worked out over. For
  a share, those are the households it is a share of. Otherwise it says "too few households", whether
  there are none or nine.
- For a **ready-made task**, at least 10 households must have it, also to print the share that has it.
- A **country** with fewer than 10 households isn't named, not even as having too few. Those countries
  are put together as "other countries", which needs 10 households as well.
- Numbers of households are rounded down to a multiple of 5, shares to 5%, and minutes to 5. How often a
  task is planned is a whole number of times in 4 weeks. A share under 10% or over 90% is printed as just
  that, so none says "nobody" or "everybody".
- A report splits by **one** thing at a time: never one task in one country.
- It is always the last finished month. The command takes no dates, no country and no household, so
  nobody can ask for two reports that differ by one household.

Rounding makes it hard, not impossible, to learn something from a report run again after one household
left. A middle figure is also one household's own, rounded, though it never says whose. So a report is for
the operator, and isn't published without a new decision.

The command reads one household at a time, keeps that household's figures only in memory, and prints and
logs nothing about it, also when it fails halfway: then it says only what kind of error it was. No report
is stored.

### 5. The switch, and the legal basis

- **"Help improve Householdr"** in the household settings is the opt-out for the figures of §3. It is
  **on** until a head switches it off, as ADR-0015 §8 decided. Off means the household is in no figure
  from the next report on. No report is stored, so there is nothing to delete.
- **Switched on again**, a household counts from the next full month. For that, one day is kept: from when
  it counts.
- The activity log says that a head changed it, as for other settings (ADR-0018 §5). It doesn't affect
  the household's own Insights page.
- Someone who **isn't a head** can ask a head, or object by writing to the operator (ADR-0012 §6).
  Their part can't be taken out alone, so the operator then leaves out the whole household, with a
  command. Only the operator can undo that. The app **doesn't show** that it happened, nor does the
  activity log: in a household of two, that would tell who objected. So the text beside the switch says,
  in every household and in the same words, that the operator can leave a household out too, and that
  the app never shows whether that happened.
- The card and the privacy policy promise the same, in the same words: figures over all households
  together, **"never which household a figure comes from"**. Not "never a figure about your household":
  a middle figure is one household's own (§4).
- **Purpose and basis.** Household, membership and chore records are also used to make these figures, on
  the basis of **legitimate interest** (f): knowing whether the app works, with only shares and middle
  figures over at least 10 households, and an opt-out. For everything else, their basis stays as it is.
- **Reading for a report isn't opening data.** ADR-0039 §3 keeps opening production data for a reported
  problem, a security incident, a request about someone's data, or misuse. This command reads every
  household that counts, for another purpose, and shows nobody a household. The worker's log says that a
  report was made and for which month, and nothing else.
- The day a household was last opened is **not** used: it is kept only for deleting inactive ones
  (ADR-0012 §2).
- The **privacy policy** says all this, and members are told in *What's new*
  ([ADR-0032](0032-whats-new-ships-with-the-app.md)). A report covers only a month that **began after
  the day the new privacy text took effect**, and only plan weeks that did. People are told ahead of that
  day, so the day they were told is too early. The operator sets the day for their instance, and without
  it there is no report.

### 6. A command, not an admin account

The app has no account that can see over all households. Whoever can run commands on the server is the
operator, and that is how it stays. A page would need such an account: a new way in, and something new to
steal. If a page is wanted later, it gets its own ADR.

On a **self-hosted** instance the command is for that instance's own operator. Nothing is sent to us
(ADR-0021 §5).

### 7. Release

The household page and the operator's figures each have their own release flag. The `figures` command
refuses to run until the switch of §5 is released to everyone, so nobody is counted who couldn't opt out.

Whether Insights is part of Free or Plus is decided with ADR-0013. That draft lists statistics per member
under Plus; those aren't built.

## Alternatives considered

- **Show only what was planned**, in every household. This was the first proposal, for what §2 says about
  a household of two. It doesn't answer whether the plan works.
- **Show only what was planned in a household of two**, and what was done from three members on. Whoever
  did all of theirs still learns about the other two, and the page would change when someone moves out.
- **Show a household of two only the average week.** It tells less about the other than week by week, but
  still how much they left undone.
- **Count a week's work as done only if it was done in that week.** Then work that was done a day later
  would never count as done.
- **Let each member see their own statistics.** They have their balance. More would invite comparing.
- **Product events for the operator's figures.** They would store again what plans and completions
  already say.
- **A minimum of 5 households.** Figures come sooner, but the first ones would be about the few households
  the operator knows best.
- **An admin page in the app.** See §6.
- **Keeping the reports that were made.** Whoever runs the command can read the database anyway, and it
  would be one more record to look after.
- **Off until a head switches it on.** The kindest default, but few would, and those few wouldn't be
  typical.

## Consequences

- With fewer than 10 households, the operator sees no figures. Asking them says more.
- New data per household: whether it helps improve Householdr, the day it counts from, and whether the
  operator left it out. It joins the data inventory (ADR-0012 §2) and goes with the household.
- `docs/self-hosting.md` explains the command.
- The legitimate interest has to be weighed in writing before the first report, as for the others.
