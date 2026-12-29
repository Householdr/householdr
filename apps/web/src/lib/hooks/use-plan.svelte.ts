import { applyAction, type ActionResult, type SubmitFunction } from '$app/forms';
import { tick } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import { balancePoints } from '#lib/balance-points.js';
import {
  calendarDays,
  dayAndTime,
  dayTime,
  fullDay,
  listOf,
  timeOf,
  weekDay,
  weekdayOn,
} from '#lib/intl.js';
import { limitWait } from '#lib/answer-limit.js';
import type { ItemOutcome } from '#lib/item-outcome.js';
import { memberName, memberNames, type Named } from '#lib/member-names.js';
import { m } from '#lib/paraglide/messages.js';
import type { OfflineCompletions } from '#lib/hooks/use-offline-completions.svelte.js';
import { openAround } from '#lib/open-around.js';
import type { PastDayWords } from '#lib/past-day.js';
import type { PastDay, Reason, RuleAgainst, UnassignedCause } from '@householdr/application';

/** A task of a week's plan, as page data. */
interface ItemData {
  id: string;
  occurrence: string;
  task: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Whether any day of its week will do, so that its date says nothing (ADR-0004 §4). */
  anyDay: boolean;
  /** Whether it is for today: its date, or at set times a part of them (ADR-0014 §2). */
  forToday: boolean;
  /** Whether its time is over while it is open, as far as the reader may know (ADR-0006 §5). */
  over: boolean;
  /** For a task at set times: its window, as epoch milliseconds, which everyone sees. */
  window: { start: number; end: number } | null;
  /** Whether the reader may mark it done now. */
  completable: boolean;
  completion: {
    id: string;
    /** `YYYY-MM-DD`. */
    day: string;
    /** How long ago that day was. */
    when: PastDay;
    /** Epoch milliseconds, for those it credits, and for everyone at set times (ADR-0018 §3). */
    at: number | null;
    doers: Named[];
    loggedBy: Named | null;
    /** Whether it waits for a head's approval, for the child who did it and heads who can give it. */
    waits: boolean;
    mayUndo: boolean;
  } | null;
  /** What moving it sends, for a head who may (ADR-0006 §2–§3). */
  move: { version: number } | null;
  /** Whether the reader may offer it in a swap (ADR-0002 §5). */
  swappable: boolean;
}

/** What was done in a week without being in its plan, as page data (ADR-0002 §4). */
interface ExtraData {
  occurrence: string;
  task: string;
  /** `YYYY-MM-DD`: the day it was planned for; none for extra work. */
  date: string | null;
  completion: NonNullable<ItemData['completion']>;
}

/** What was done in a week without being in its plan, as the page shows it. */
export interface ShownExtra {
  occurrence: string;
  task: string;
  done: NonNullable<ShownItem['done']>;
}

/** A swap waiting for an answer, as page data (ADR-0002 §5). */
export interface SwapData {
  id: string;
  from: Named & { id: string };
  to: Named & { id: string };
  /** The assignments it moves, by id. */
  give: string;
  take: string | null;
  /** The reader's own, now and once they do what they then have; none if they aren't in it. */
  balance: { now: number; after: number } | null;
  mayAnswer: boolean;
  mayWithdraw: boolean;
}

/** A swap as the page shows it: what is offered, what it does to the reader's balance, and answering it. */
export interface ShownSwap {
  id: string;
  said: string;
  balance: string | null;
  /** Whether the reader may accept or decline it; else it waits for the other. */
  mayAnswer: boolean;
  /** Whether the reader may withdraw it. */
  mayWithdraw: boolean;
  waiting: string | null;
}

/** A week's plan, as page data. */
export interface WeekData {
  start: string;
  last: string;
  status: 'draft' | 'published';
  version: number;
  publishAt: number | null;
  members: {
    id: string;
    name: string;
    /** Whether the reader, a head, acts for them, as they have no account. */
    actsFor: boolean;
    assignments: (ItemData & { cost: number | null; reason: Reason })[];
  }[];
  unassigned: (ItemData & { cause: UnassignedCause })[];
  /** For heads, while it is a draft: who joined after it was made. */
  joinedSince: { id: string; name: string }[];
  /** And whether days away in its week changed after it was made, never whose (ADR-0005 §2). */
  awayChanged: boolean;
  youJoinedSince: boolean;
  alsoDone: ExtraData[];
}

/** A member the reader can say did a task, and whether the form starts with them chosen. */
interface Choice {
  id: string;
  name: string;
  checked: boolean;
}

/**
 * A task as the plan shows it: its day in words, its points for the reader, and why; once done, by
 * whom and when; and while it can be, how to mark it done (ADR-0006 §4).
 */
export interface ShownItem {
  id: string;
  /** What its controls' ids start with: unique on the page. */
  key: string;
  occurrence: string;
  task: string;
  date: string;
  day: string;
  /** Whether `day` says "any day" of the week rather than naming one. */
  anyDay: boolean;
  /** Whether it is for today, which it says beside its times, or else its day. */
  forToday: boolean;
  /** That its time is over, while it is open and the reader may know it. */
  over: string | null;
  /** For a task at set times: when its window opens and closes, as a weekday and a time. */
  times: { from: string; to: string } | null;
  points: string | null;
  /** None in a household of one, where every task is for its member (ADR-0036 §2). */
  why: string | null;
  /** Who did it and when, who logged it if not only they did, and undoing it, if the reader may. */
  done: {
    /** What it says, around the day, which shows the exact day in a tooltip (ADR-0008 §6). */
    said: { before: string; day: PastDayWords; after: string };
    loggedBy: string | null;
    waits: boolean;
    undo: { completion: string; label: string } | null;
  } | null;
  /** Right after the reader did it, now and then: how it was for them (ADR-0003 §3b). */
  feedback: { completion: string; question: string } | null;
  /**
   * On the reader's own task, and for a head on one of a member they act for or that nobody has,
   * while it can be marked done or once it is: the box that says whether
   * it is, which ticks it with one tap or unticks it to undo it, when the reader may (ADR-0006 §4).
   */
  check: {
    checked: boolean;
    /** Its name, which says the task and its day whether it is ticked or not. */
    label: string;
    /** What ticking or unticking it sends; none when the reader may not undo it. */
    action: 'complete' | 'undo' | null;
    /** Who did it, when that isn't the reader: the member they mark it done for. */
    doer: string | null;
    /** The completion unticking it undoes. */
    completion: string | null;
  } | null;
  /** What opens the choices that involve someone else, where there is more than one. */
  choices: string;
  /**
   * Marked done here without a connection (ADR-0019 §7), until the plan shows it: that it still has
   * to be sent, or is done since, and how to take it back, when no box does.
   */
  waiting: { said: string; undo: string | null } | null;
  /**
   * While it can be marked done: the choice of who did it, starting with its assignee, or the
   * reader for a task nobody has.
   */
  complete: {
    summary: string;
    label: string;
    choices: Choice[];
    /** Why the choice wasn't accepted, which opens it. */
    problem: string | null;
  } | null;
  /** Whether the reader may move it, also while it is marked done and so isn't offered to be. */
  mayMove: boolean;
  /**
   * For a head, while it can be moved: the choice of whom to give it to instead, starting with
   * whoever has it, or in a draft to nobody, and the version it is moved from (ADR-0006 §2–§3, ADR-0019 §5). Once a rule of
   * the task was against the member chosen: why, and going ahead anyway (ADR-0001 §7).
   */
  move: {
    label: string;
    version: number;
    choices: Choice[];
    warning: { member: string; said: string; button: string; label: string } | null;
  } | null;
  /**
   * While the reader may offer it in a swap: whose it is, and the choice of to whom and for what,
   * one of their open tasks in the same plan or nothing, by member (ADR-0002 §5).
   */
  swap: {
    from: string;
    label: string;
    members: { id: string; name: string; choices: { value: string; label: string }[] }[];
  } | null;
  /** Once the reader offered it, until it is answered: to whom, in words. */
  offered: string | null;
}

/** A week's plan as the page shows it, all in words. */
export interface ShownWeek {
  /** Its heading's id. */
  id: string;
  /** Its first day, `YYYY-MM-DD`, which publishing's outcome names. */
  start: string;
  heading: string;
  /** For heads, while it is a draft: who sees it, and until when. */
  draft: string | null;
  /** What publishing it early sends, for a head who may. */
  publish: { week: string; version: number } | null;
  /**
   * For heads, while it is a draft: what drafting it again does, or who joined after it was made
   * and gets nothing from it, in words, and what drafting it again sends (ADR-0002 §1,
   * clarification; ADR-0006 §2).
   */
  redraft: { said: string; week: string } | null;
  members: ShownMember[];
  unassigned: ShownItem[];
  /** What becomes of what nobody has, before and after publishing. */
  unassignedIntro: string;
  alsoDone: ShownExtra[];
}

/** What a member does in a week's plan, as the page shows it. */
export interface ShownMember {
  id: string;
  heading: string;
  /** Whether they are the reader, whose own list is open and comes first. */
  yours: boolean;
  /** How many of their tasks are done, or in a draft, how many they have. */
  progress: string;
  /** How many of them wait for approval, as far as the reader may know (ADR-0006 §4). */
  waits: string | null;
  /** Whether their list is open to begin with: the reader's, and one a form was just sent from. */
  startsOpen: boolean;
  /** What it says instead of a list, when they have no task. */
  nothing: string;
  items: ShownItem[];
}

/** Why an occurrence went to someone else, and to the reader (ADR-0001 §7, ADR-0007 §5). */
const reasons: Record<Reason, { other: (name: string) => string; you: () => string }> = {
  'lowest relative load': {
    other: (name) => m['plan.reason.lowest-relative-load']({ name }),
    you: m['plan.reason.lowest-relative-load-you'],
  },
  'only eligible member': {
    other: (name) => m['plan.reason.only-eligible']({ name }),
    you: m['plan.reason.only-eligible-you'],
  },
  'catching up': { other: () => m['plan.reason.catching-up'](), you: m['plan.reason.catching-up'] },
  'someone else had it twice': {
    other: () => m['plan.reason.had-twice'](),
    you: m['plan.reason.had-twice'],
  },
  bound: { other: (name) => m['plan.reason.bound']({ name }), you: m['plan.reason.bound-you'] },
  'assigned by head': {
    other: (name) => m['plan.reason.assigned-by-head']({ name }),
    you: m['plan.reason.assigned-by-head-you'],
  },
  linked: { other: (name) => m['plan.reason.linked']({ name }), you: m['plan.reason.linked-you'] },
  're-allocated: member unavailable': {
    other: (name) => m['plan.reason.reallocated']({ name }),
    you: m['plan.reason.reallocated-you'],
  },
  swapped: {
    other: (name) => m['plan.reason.swapped']({ name }),
    you: m['plan.reason.swapped-you'],
  },
};

/** Why a task's rules keep it from someone, for heads, who see them (ADR-0001 §3). */
const rulesSaid: Record<RuleAgainst, (inputs: { task: string; name: string }) => string> = {
  excluded: m['plan.move-excluded'],
  'too-young': m['plan.move-too-young'],
};

/** Stands for the day in a sentence, to split it there: a character no message has. */
const mark = '\uE000';

/** Why nobody has an occurrence, for heads (ADR-0001 §7, clarification). */
const causes: Record<UnassignedCause, () => string> = {
  'nobody eligible': m['plan.cause.nobody-eligible'],
  'bound member not eligible': m['plan.cause.bound-member-not-eligible'],
  'linked member not eligible': m['plan.cause.linked-member-not-eligible'],
  'unassigned by head': m['plan.cause.unassigned-by-head'],
};

/**
 * What the plan's page needs besides its data (CODE-9): this week's and next week's plans in the
 * reader's words, with days in `locale`, the page's language with the account's conventions
 * (ADR-0008 §6), and times in the household's time zone (UI-22), and the focus kept once publishing
 * takes its button with it (UI-7).
 */
export function usePlan(
  data: () => {
    timeZone: string;
    locale: string;
    you: string;
    /** Whether it is a household of one, with nobody to divide with (ADR-0036 §2). */
    alone: boolean;
    mayPublish: boolean;
    thisWeek: WeekData | null;
    nextWeek: WeekData | null;
    swaps: SwapData[];
  },
  outcome: () => ItemOutcome | null | undefined,
  offline: OfflineCompletions,
) {
  /** The completion whose question the reader skipped, which nothing else knows (ADR-0003 §3b). */
  let skipped = $state<string | null>(null);

  /** A member by name, the reader as “you” (UI-21). */
  const nameOf = (member: Named) => memberName(member, data().you);
  /** Members by name. */
  const names = (list: readonly Named[]) => memberNames(list, data());

  /** Who did it and when: the time for those it credits only (ADR-0018 §3). */
  const doneOf = (done: NonNullable<ItemData['completion']>, task: string, day: string) => {
    const { timeZone, locale } = data();
    const doers = names(done.doers);
    // Today, yesterday, or which day of this plan week (ADR-0008 §6, clarification), with its date
    // where a longer week (ADR-0006 §1) has that weekday twice.
    const when =
      done.when === 'today'
        ? m['plan.done-today']()
        : done.when === 'yesterday'
          ? m['plan.done-yesterday']()
          : m['plan.done-on']({
              weekday:
                done.when === 'some-days-ago'
                  ? weekdayOn(done.day, locale)
                  : weekDay(done.day, locale),
            });
    // The sentence around the day, so the day alone carries the tooltip.
    const time = done.at === null ? null : timeOf(done.at, timeZone, locale);
    // Alone, that they did it themselves says nothing (ADR-0036 §2); a former member still shows.
    const byYou = data().alone && done.doers.every(({ id }) => id === data().you);
    const sentence = byYou
      ? time === null
        ? m['plan.done-alone']({ day: mark })
        : m['plan.done-at-alone']({ day: mark, time })
      : time === null
        ? m['plan.done']({ day: mark, doers })
        : m['plan.done-at']({ day: mark, time, doers });
    const [before = '', after = ''] = sentence.split(mark);
    return {
      said: {
        before,
        day: { said: when, exact: fullDay(done.day, locale), datetime: done.day },
        after,
      },
      loggedBy: done.loggedBy && m['plan.logged-by']({ name: nameOf(done.loggedBy) }),
      waits: done.waits,
      undo: done.mayUndo
        ? { completion: done.id, label: m['plan.undo-label']({ task, day }) }
        : null,
    };
  };

  /** Why the choice of who did a task wasn't accepted, if the last form sent it. */
  const choiceProblem = (occurrence: string) => {
    const last = outcome();
    return last?.occurrence === occurrence && last.problem === 'no-doers'
      ? m['plan.no-doers']()
      : null;
  };

  /** Why a head may want to draft `week` again, or else what that does, in words. */
  const whyRedraft = ({ start, last, joinedSince, awayChanged }: WeekData) => {
    const { locale, alone } = data();
    const days = calendarDays(start, last, locale);
    if (alone) {
      return awayChanged
        ? [m['availability.draft-before-alone']({ days })]
        : [m['plan.replan-intro']()];
    }
    const names = listOf(
      joinedSince.map(({ name }) => name),
      locale,
    );
    const why = [
      ...(joinedSince.length > 0
        ? [m['plan.joined-since']({ count: joinedSince.length, names })]
        : []),
      ...(awayChanged ? [m['availability.draft-before']({ days })] : []),
    ];
    return why.length > 0 ? why : [m['plan.redraft-intro']()];
  };

  const shown = (
    week: WeekData,
    id: string,
    heading: (days: string) => string,
    anyDay: () => string,
  ): ShownWeek => {
    const { timeZone, locale, you, mayPublish, alone } = data();
    const draft = week.status === 'draft';
    const people = week.members.map(({ id: member, name }) => ({
      id: member,
      name: member === you ? m['household.you']({ name }) : name,
    }));
    const item = (row: ItemData, assignee: string | null, actsFor: boolean) => {
      // Its date shows only where it is for that day (ADR-0004 §4, ADR-0038 §1).
      const day = row.anyDay ? anyDay() : weekDay(row.date, locale);
      const own = assignee === you;
      const last = outcome();
      const warned =
        last?.assignment === row.id && last.rule
          ? people.find((person) => person.id === last.member)
          : undefined;
      const label = m['plan.done-label']({ task: row.task, day });
      const kept = !row.completion && offline.has(row.occurrence);
      const offer = row.swappable && data().swaps.find((swap) => swap.give === row.id);
      const offeredTo = offer && people.find((person) => person.id === offer.to.id);
      // One tap for the reader's own, and for a head also for someone who can't do it themselves, and
      // to pick up what nobody has (ADR-0006 §4).
      const direct = own || actsFor;
      const doer = own ? null : assignee;
      const check: ShownItem['check'] = !direct
        ? null
        : row.completion
          ? {
              checked: true,
              label,
              action: row.completion.mayUndo ? 'undo' : null,
              completion: row.completion.id,
              doer,
            }
          : row.completable
            ? { checked: kept, label, action: 'complete', completion: null, doer }
            : null;
      return {
        id: row.id,
        key: `${id}-${row.occurrence}`,
        occurrence: row.occurrence,
        task: row.task,
        date: row.date,
        day,
        anyDay: row.anyDay,
        forToday: row.forToday,
        over: row.over && !kept ? m['plan.over']() : null,
        times: row.window && {
          from: dayTime(row.window.start, timeZone, locale),
          to: dayTime(row.window.end, timeZone, locale),
        },
        done: row.completion && doneOf(row.completion, row.task, day),
        feedback:
          row.completion && row.completion.id === last?.ask && row.completion.id !== skipped
            ? {
                completion: row.completion.id,
                question: m['plan.feedback-question']({ task: row.task }),
              }
            : null,
        check,
        choices: own ? m['plan.someone-else']() : m['plan.choose-who'](),
        waiting: kept
          ? {
              said: offline.waits(row.occurrence)
                ? offline.stays(row.occurrence)
                  ? m['kept.waiting']()
                  : m['plan.waiting']()
                : m['plan.completed']({ task: row.task }),
              undo: check ? null : m['plan.undo-label']({ task: row.task, day }),
            }
          : null,
        complete:
          row.completable && !kept && !alone
            ? {
                summary: direct ? m['plan.done-with-others']() : m['plan.mark-done'](),
                label: m['plan.mark-done-label']({ task: row.task, day }),
                choices: people.map((person) => ({
                  ...person,
                  checked: person.id === (assignee ?? you),
                })),
                problem: choiceProblem(row.occurrence),
              }
            : null,
        mayMove: row.move !== null,
        // Marked done, sent or not, it isn't offered to anyone else, so sending it folds nothing away.
        move:
          row.move && !kept && !alone
            ? {
                label: m['plan.move-label']({ task: row.task, day }),
                version: row.move.version,
                choices: [
                  ...people.map((person) => ({ ...person, checked: person.id === assignee })),
                  // In a draft, a head can take it away from everyone (ADR-0006 §2).
                  ...(draft && assignee !== null
                    ? [{ id: 'nobody', name: m['plan.move-nobody'](), checked: false }]
                    : []),
                ],
                warning:
                  warned && last?.rule
                    ? {
                        member: warned.id,
                        said: rulesSaid[last.rule]({ task: row.task, name: warned.name }),
                        button: m['plan.move-anyway']({ name: warned.name }),
                        label: m['plan.move-anyway-label']({
                          name: warned.name,
                          task: row.task,
                          day,
                        }),
                      }
                    : null,
              }
            : null,
        swap:
          row.swappable && !kept && !alone && assignee !== null && !offer
            ? {
                from: assignee,
                label: m['plan.swap-label']({ task: row.task, day }),
                members: week.members
                  .filter((member) => member.id !== assignee)
                  .map((member) => {
                    const name = people.find((person) => person.id === member.id)?.name ?? '';
                    const choices = [
                      { value: `${member.id}:`, label: m['plan.swap-hand-off']({ name }) },
                      ...member.assignments
                        .filter((a) => a.completion === null && !offline.has(a.occurrence))
                        .map((a) => ({
                          value: `${member.id}:${a.id}`,
                          label: m['plan.swap-trade']({
                            name,
                            task: a.task,
                            day: a.anyDay ? anyDay() : weekDay(a.date, locale),
                          }),
                        })),
                    ];
                    return { id: member.id, name, choices };
                  }),
              }
            : null,
        offered: offeredTo ? m['plan.swap-offered']({ name: offeredTo.name }) : null,
      };
    };
    return {
      id,
      start: week.start,
      heading: heading(calendarDays(week.start, week.last, locale)),
      // A draft of a week begun already, such as the one a household started in, has no time to
      // be published at: a head publishes it (ADR-0007 §3).
      // Alone, it is simply next week's plan, with nobody to check it for (ADR-0036 §3).
      draft:
        draft && !alone
          ? week.publishAt === null
            ? m['plan.draft-heads-publish']()
            : m['plan.draft']({ when: dayAndTime(week.publishAt, timeZone, locale) })
          : null,
      publish: draft && mayPublish && !alone ? { week: week.start, version: week.version } : null,
      // Heads re-run the allocator on a draft at any time, keeping what they moved (ADR-0006 §2);
      // above all once someone joined after it was made (ADR-0002 §1, clarification) or days away
      // changed (ADR-0005 §2).
      redraft:
        draft && mayPublish
          ? {
              said: whyRedraft(week).join(' '),
              week: week.start,
            }
          : null,
      members: week.members.map((member) => {
        const yours = member.id === you;
        const last = outcome();
        const { length: count } = member.assignments;
        const completions = member.assignments.flatMap(({ completion }) => completion ?? []);
        // Done as well, though the plan's own data doesn't have it yet (ADR-0019 §7).
        const sent = member.assignments.filter(
          (a) => !a.completion && offline.has(a.occurrence) && !offline.waits(a.occurrence),
        ).length;
        const waiting = completions.filter(({ waits }) => waits).length;
        return {
          id: member.id,
          heading: yours ? m['household.you']({ name: member.name }) : member.name,
          yours,
          progress: draft
            ? m['plan.list-tasks']({ count })
            : m['plan.list-done']({ done: completions.length + sent, count }),
          waits: waiting > 0 ? m['plan.list-waits']({ count: waiting }) : null,
          // Without JavaScript the page is another one after each form, which shows what it did.
          startsOpen:
            yours ||
            member.assignments.some((a) =>
              last?.assignment ? a.id === last.assignment : a.occurrence === last?.occurrence,
            ),
          // Someone new has their first plan with the next one made (ADR-0005 §4).
          nothing: yours && week.youJoinedSince ? m['plan.nothing-yet']() : m['plan.nothing'](),
          items: member.assignments.map((a) => ({
            ...item(a, member.id, member.actsFor),
            points:
              a.cost === null || alone ? null : m['plan.points']({ count: Math.round(a.cost) }),
            why: alone
              ? null
              : yours
                ? reasons[a.reason].you()
                : reasons[a.reason].other(member.name),
          })),
        };
      }),
      unassignedIntro: draft ? m['plan.unassigned-intro']() : m['plan.unassigned-published'](),
      unassigned: week.unassigned.map((u) => ({
        ...item(u, null, true),
        points: null,
        // Over by now, why nobody could take it then says nothing any more.
        why: alone || (u.over && u.cause === 'nobody eligible') ? null : causes[u.cause](),
      })),
      alsoDone: week.alsoDone.map(({ occurrence, task, date, completion }) => ({
        occurrence,
        task,
        done: doneOf(completion, task, weekDay(date ?? completion.day, locale)),
      })),
    };
  };

  const weeks = $derived.by(() => {
    const { thisWeek, nextWeek } = data();
    return [
      thisWeek &&
        shown(
          thisWeek,
          'this-week',
          (days) => m['plan.this-week']({ days }),
          m['plan.any-day-this-week'],
        ),
      nextWeek &&
        shown(
          nextWeek,
          'next-week',
          (days) => m['plan.next-week']({ days }),
          m['plan.any-day-next-week'],
        ),
    ].filter((week) => week !== null);
  });

  /** Each swap waiting for an answer, in words, with the reader as "you" (UI-21). */
  const swaps = $derived.by((): ShownSwap[] => {
    const { you } = data();
    const items = weeks.flatMap((week) => [
      ...week.members.flatMap((member) => member.items),
      ...week.unassigned,
    ]);
    const what = (assignment: string) => {
      const item = items.find((i) => i.id === assignment);
      return item ? m['plan.swap-task']({ task: item.task, day: item.day }) : '';
    };
    // Someone in a swap is a member now, but a name may be gone with their profile (ADR-0012 §6).
    const nameOf = ({ name }: Named) => name ?? m['plan.a-former-member']();
    const named = (person: Named) =>
      person.id === you ? m['household.you']({ name: nameOf(person) }) : nameOf(person);
    return data().swaps.map((swap) => ({
      id: swap.id,
      said:
        swap.take === null
          ? m['plan.swap-offer-hand-off']({
              from: named(swap.from),
              to: named(swap.to),
              give: what(swap.give),
            })
          : m['plan.swap-offer-trade']({
              from: named(swap.from),
              to: named(swap.to),
              give: what(swap.give),
              take: what(swap.take),
            }),
      balance:
        swap.balance &&
        m['plan.swap-balance']({
          now: balancePoints(swap.balance.now, data().locale),
          after: balancePoints(swap.balance.after, data().locale),
        }),
      mayAnswer: swap.mayAnswer,
      mayWithdraw: swap.mayWithdraw,
      waiting: swap.mayAnswer ? null : m['plan.swap-waiting']({ name: nameOf(swap.to) }),
    }));
  });

  /** That a task isn't for `member`, by its rules: the reader, or a profile they act for. */
  const notForThem = (assignment: string | undefined, member: string | undefined) => {
    const { you } = data();
    const lists = weeks.flatMap((week) => week.members);
    const task = lists.flatMap(({ items }) => items).find((item) => item.id === assignment)?.task;
    if (task === undefined) return m['plan.swap-gone']();
    if (member === you) return m['plan.swap-not-for-you']({ task });
    const name = lists.find(({ id }) => id === member)?.heading ?? '';
    return m['plan.swap-not-for']({ task, name });
  };

  /** The task the last form sent was about, with the week it is in. */
  const lastItem = $derived.by(() => {
    const last = outcome();
    const items = weeks.flatMap((week) =>
      [...week.members.flatMap((member) => member.items), ...week.unassigned].map((item) => ({
        week: week.start,
        item,
      })),
    );
    return (
      items.find(({ item }) => item.id === last?.assignment) ??
      // No assignment was sent, or it is gone since, as when the draft was made again.
      items.find(({ item }) => item.occurrence === last?.occurrence) ??
      null
    );
  });

  /** What undoing something the plan doesn't have came to, if the last form did that. */
  const undoneBeside = $derived.by(() => {
    const last = outcome();
    if (lastItem || !last?.occurrence) return null;
    if (last.undone) return 'undone';
    return last.problem === 'not-found' || last.problem === 'week-over' ? 'failed' : null;
  });

  const itemOf = (occurrence: string) =>
    weeks
      .flatMap((week) => [...week.members.flatMap(({ items }) => items), ...week.unassigned])
      .find((item) => item.occurrence === occurrence);

  /** Why `task` couldn't be marked done, in words (CODE-13). */
  const notDone = (last: ItemOutcome, task: string) => {
    if (last.problem === 'already-done') {
      return m['plan.already-done']({ task, doers: names(last.doers ?? []) });
    }
    if (last.problem === 'week-over') return m['plan.complete-week-over']({ task });
    if (last.problem !== 'not-for-them') return m['plan.not-completable']({ task });
    const people = weeks.flatMap((week) => week.members);
    // Whoever may move it can still have it done by them (ADR-0001 §7, clarification).
    return !itemOf(last.occurrence ?? '')?.mayMove
      ? m['plan.pick-up-not-for-you']({ task })
      : m['plan.pick-up-not-for']({
          task,
          move: m['plan.move'](),
          names: listOf(
            (last.members ?? []).map(
              (id) => people.find((person) => person.id === id)?.heading ?? '',
            ),
            data().locale,
          ),
        });
  };

  /** Whether the plan shows `completion`, which the reader may undo. */
  const showsDone = (completion: string) =>
    weeks.some((week) =>
      [...week.members.flatMap(({ items }) => items), ...week.unassigned, ...week.alsoDone].some(
        ({ done }) => done?.undo?.completion === completion,
      ),
    );

  /**
   * What the plan showed when it was last unsure whether a form went through, and the completion that
   * form undoes, if it does.
   */
  let unsureOf = $state.raw<{ plan: unknown; undoes?: string }>();

  /** Says on the plan that a form may not have gone through, instead of on an error page. */
  const stayOpen = (status: number, problem: 'unsure' | 'no-answer', undoes?: string) => {
    unsureOf = { plan: data(), undoes };
    return applyAction({ type: 'failure', status, location: location.href, data: { problem } });
  };

  /** Says on the plan that no answer came, so that it isn't known whether it went through. */
  const noAnswer = (undoes?: string) => stayOpen(504, 'no-answer', undoes);

  /**
   * Leaves the plan open when a form ends in an error while tasks marked done still wait: the error
   * page in its place would lose them. The page then says so (`unsure`).
   */
  const leftOpen = async (result: ActionResult) => {
    if (result.type !== 'error' || !offline.waiting) return false;
    await stayOpen(result.error.status, 'unsure');
    return true;
  };

  /**
   * Moves the focus to the first of `targets`, by id, that is there, and opens what it is folded in,
   * such as the list of the member a task was moved to.
   */
  const focusFirst = async (targets: readonly string[]) => {
    await tick();
    const target = targets.map((id) => document.getElementById(id)).find((found) => found);
    // A summary shows while its own part is closed.
    const within = target?.matches('summary') ? target.parentElement : target;
    if (within) openAround(within);
    target?.focus();
  };

  /**
   * Takes back a task marked done without a connection, then moves the focus: to the summary when it
   * may be done already.
   */
  const takeBack = async (occurrence: string, ...targets: string[]) => {
    if (await offline.takeBack(occurrence)) await focusFirst(targets);
    else await noAnswer();
  };

  /** The tasks whose being marked done is on its way, without an answer yet. */
  const marking = new SvelteSet<string>();

  return {
    /** What became of tasks marked done without a connection, once sent, in words (UI-12). */
    get offlineSaid() {
      const { sent, refused } = offline;
      return [
        ...(sent.length > 0 ? [m['plan.sent']({ tasks: listOf(sent, data().locale) })] : []),
        ...refused.map(({ task, outcome: last }) => notDone(last, task)),
      ];
    },
    takeBack,
    /** Whether a task marked done without a connection still waits to be sent. */
    get unsent() {
      return offline.waiting;
    },
    /** Whether what waits needs signing in again first. */
    get signedOut() {
      return offline.signedOut;
    },
    /**
     * Why the last form may not have gone through, when the plan stayed open instead, in words. Not
     * once the plan loaded since, as it then shows whether it did; but what is still to be undone
     * then looks as before, also when the plan loaded for another change, so that stays said.
     */
    get unsure() {
      const undoes = unsureOf?.undoes;
      if (data() !== unsureOf?.plan && !(undoes && showsDone(undoes))) return '';
      const problem = outcome()?.problem;
      // Tasks may have waited when it was sent, and be sent since.
      if (problem === 'unsure' || (problem === 'no-answer' && offline.waiting)) {
        return m['plan.unsure']();
      }
      return problem === 'no-answer' ? m['plan.no-answer']() : '';
    },
    /** Whether something in them waits for a head's approval, as far as the reader may know. */
    get waits() {
      return weeks.some((week) =>
        [
          ...week.members.flatMap((member) => member.items),
          ...week.unassigned,
          ...week.alsoDone,
        ].some((item) => item.done?.waits),
      );
    },
    get weeks() {
      return weeks;
    },
    /** The id of the heading of next week's draft, below this week's plan, for a head to publish. */
    get nextDraft() {
      return weeks.slice(1).find(({ publish }) => publish)?.id;
    },
    get swaps() {
      return swaps;
    },
    /** What the last answer to a swap, or withdrawing it, did, or why it didn't go through, in words (UI-12). */
    swapStatus: () => {
      const last = outcome();
      if (last?.answered === 'accepted') return m['plan.swap-accepted']();
      if (last?.answered === 'declined') return m['plan.swap-declined']();
      if (last?.answered === 'withdrawn') return m['plan.swap-withdrawn']();
      return '';
    },
    swapProblem: () => {
      const problem = outcome()?.swapProblem;
      if (problem === 'gone') return m['plan.swap-gone']();
      if (problem === 'not-found') return m['plan.swap-not-waiting']();
      if (problem === 'not-for-them') {
        const swap = data().swaps.find(({ id }) => id === outcome()?.swap);
        return notForThem(swap?.give, swap?.to.id);
      }
      return '';
    },
    /** What undoing something that this week's plan doesn't have did, or why it didn't go through. */
    get undoneBeside() {
      return undoneBeside;
    },
    /** What marking a task of `week` done, or undoing it, did, in words (UI-12). */
    statusOf: (week: string) => {
      const last = outcome();
      if (lastItem?.week !== week || !last || last.problem) return '';
      const { task, feedback } = lastItem.item;
      if (last.waiting) {
        const { occurrence } = lastItem.item;
        if (!offline.waits(occurrence) || offline.signedOut) return '';
        return offline.stays(occurrence)
          ? m['kept.waiting-status']({ task })
          : m['plan.waiting-status']({ task });
      }
      if (last.answeredFeedback) return m['plan.feedback-saved']();
      if (last.completed && feedback) return m['plan.completed-ask']({ task });
      if (last.completed) return m['plan.completed']({ task });
      if (last.undone) return m['plan.reopened']({ task });
      if (last.unassigned) return m['plan.unassigned-now']({ task });
      if (last.moved) return m['plan.moved']({ task });
      if (last.proposed) return m['plan.swap-proposed']({ task });
      return '';
    },
    /** Why marking a task of `week` done, or undoing it, didn't go through, in words. */
    problemOf: (week: string) => {
      const last = outcome();
      if (lastItem?.week !== week || !last?.problem) return null;
      const { task, key } = lastItem.item;
      switch (last.problem) {
        case 'no-doers':
          return {
            heading: m['plan.complete-failed'](),
            message: m['plan.no-doers-summary']({ task }),
            fields: [{ id: `${key}-who`, problem: m['plan.no-doers']() }],
          };
        case 'week-over':
          return {
            heading: m['plan.undo-failed'](),
            message: m['plan.week-over']({ task }),
            fields: [],
          };
        case 'not-found':
          return {
            heading: m['plan.undo-failed'](),
            message: m['plan.undone-already']({ task }),
            fields: [],
          };
        case 'feedback-gone':
          return {
            heading: m['comparisons.not-saved'](),
            message: m['plan.feedback-gone']({ task }),
            fields: [],
          };
        case 'move-conflict':
          return {
            heading: m['plan.move-failed'](),
            message: m['plan.move-changed']({ task }),
            fields: [],
          };
        case 'against-rule': {
          const warning = lastItem.item.move?.warning;
          return {
            heading: m['plan.move-check'](),
            message: warning?.said ?? m['plan.not-movable']({ task }),
            fields: warning ? [{ id: `${key}-move-anyway`, problem: warning.button }] : [],
          };
        }
        case 'swap-not-for-them':
          return {
            heading: m['plan.swap-failed'](),
            message: notForThem(last.take, lastItem.item.swap?.from),
            fields: [],
          };
        case 'swap-already':
          return {
            heading: m['plan.swap-failed'](),
            message: m['plan.swap-already']({ task }),
            fields: [],
          };
        case 'swap-not-swappable':
          return {
            heading: m['plan.swap-failed'](),
            message: m['plan.swap-not-swappable']({ task }),
            fields: [],
          };
        case 'not-movable':
          return {
            heading: m['plan.move-failed'](),
            message: m['plan.not-movable']({ task }),
            fields: [],
          };
        default:
          return {
            heading: m['plan.complete-failed'](),
            message: notDone(last, task),
            fields: [],
          };
      }
    },
    /**
     * Sends a task's form, then, once it went through, moves the focus to the first of `targets`,
     * by id, that is there: the box itself on the reader's own task, else Undo after marking it
     * done, or the choice of who did it after undoing (UI-7).
     * When it didn't go through, the summary of why takes the focus instead, and the plan shows
     * what is there now, such as who did it already (ADR-0019 §6), as it does without JavaScript.
     */
    thenFocus:
      (...targets: string[]): SubmitFunction =>
      ({ action, formData, cancel, controller }) => {
        const marksDone = ['?/complete', '?/completeBy'].includes(action.search);
        const sent = formData.get('occurrence');
        const occurrence = typeof sent === 'string' ? sent : '';
        const { you } = data();
        const keep = async (tried: boolean) => {
          const task = itemOf(occurrence)?.task ?? '';
          // Nobody chosen is a problem to solve now, as the server would say.
          if (action.search === '?/completeBy' && !formData.has('doer')) {
            await applyAction({
              type: 'failure',
              status: 400,
              location: location.href,
              data: { occurrence, problem: 'no-doers' },
            });
            return;
          }
          const kept = await offline.keep(occurrence, you, {
            task,
            action,
            body: formData,
            tried,
          });
          if (kept) await focusFirst(targets);
        };
        if (marksDone && offline.has(occurrence)) {
          cancel();
          void takeBack(occurrence, ...targets);
          return;
        }
        // Tapped again meanwhile, it could wait again once taken back.
        if (marksDone && marking.has(occurrence)) {
          cancel();
          return;
        }
        if (marksDone && !navigator.onLine) {
          cancel();
          void keep(false);
          return;
        }
        const limited = marksDone || action.search === '?/undo';
        /**
         * What comes of it without an answer from the server: marked done, it waits as if there was no
         * connection. Undoing isn't kept, but the plan is: loading it would fail or hang as well.
         */
        const unanswered = () => {
          marking.delete(occurrence);
          if (marksDone) return keep(true);
          const undoes = formData.get('completion');
          return noAnswer(typeof undoes === 'string' ? undoes : undefined);
        };
        const answered = limited ? limitWait(controller, unanswered) : undefined;
        if (limited && marksDone) marking.add(occurrence);
        return async ({ result, update }) => {
          answered?.();
          marking.delete(occurrence);
          // Someone else signed in meanwhile: what came of it isn't for them.
          if (data().you !== you) return;
          if (limited && result.type === 'error' && result.error.status >= 500) {
            await unanswered();
            return;
          }
          if (await leftOpen(result)) return;
          await update({ refreshAll: true });
          if (result.type === 'success') await focusFirst(targets);
        };
      },
    /**
     * Takes away the question about `completion`, without sending anything, and moves the focus to
     * the first of `targets` that is there (UI-7).
     */
    skipFeedback: (completion: string, ...targets: string[]) => {
      skipped = completion;
      void focusFirst(targets);
    },
    /**
     * Publishes a draft, then moves the focus to `target`, its week's heading, once the button is
     * gone with the draft. When it didn't go through, the summary of why takes the focus instead,
     * and the plan shows what is there now (ADR-0019 §5), as it does without JavaScript.
     */
    publishThenFocus:
      (target: () => HTMLElement | undefined): SubmitFunction =>
      () =>
      async ({ result, update }) => {
        if (await leftOpen(result)) return;
        await update({ refreshAll: true });
        if (result.type === 'success') target()?.focus();
      },
    /**
     * Answers a swap, or withdraws it. The plan loads again after a refusal too, as without JavaScript: it may be
     * answered already. The summary of why takes the focus.
     */
    answer: (() =>
      async ({ result, update }) => {
        if (!(await leftOpen(result))) await update({ refreshAll: true });
      }) satisfies SubmitFunction,
  };
}
