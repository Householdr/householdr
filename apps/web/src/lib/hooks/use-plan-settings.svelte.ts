import { draftChoices, publishChoices } from '@householdr/domain';
import { calendarDays, clockTime, fullDay, weekdayName } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import type { PlanSettingsField, RebalancePreset } from '@householdr/application';

const rates: Record<RebalancePreset, () => string> = {
  fast: m['plan-settings.rate-fast'],
  normal: m['plan-settings.rate-normal'],
  slow: m['plan-settings.rate-slow'],
};

/** A week of another length, as page data: its first and last day, and the first day after it. */
export interface OddWeekData {
  start: string;
  last: string;
  end: string;
  days: number;
  /** Whether the start day can't change again until it is over. */
  fixed: boolean;
}

/** A setting: its label, its choices in words, and what to say when none of them was chosen. */
interface PlanChoice {
  field: PlanSettingsField;
  label: string;
  options: { value: string; words: string }[];
  problem: string;
  hint: string | null;
}

/**
 * The choices of how the household's weeks are planned, in words: the day weeks start on (ADR-0006
 * §1), when a plan is drafted and published (§2), and how fast balances even out (ADR-0002 §3), with
 * days and times as `locale` writes them. For someone `alone`, only the day and when they see next
 * week's plan: there is nobody to publish it for or to even out with (ADR-0036 §2, §3). While the
 * week of another length is published and not over, the day is no choice, but said with when it is
 * one again.
 */
export function usePlanSettings(
  data: () => {
    locale: string;
    alone: boolean;
    settings: { weekStart: number };
    oddWeek: OddWeekData | null;
  },
) {
  /** The week of another length in words, such as “12 – 21 October 2026”, and its days. */
  const oddWeek = $derived.by(() => {
    const { locale, oddWeek: week } = data();
    return week && { week: calendarDays(week.start, week.last, locale), days: week.days };
  });
  const choices = $derived.by((): PlanChoice[] => {
    const { locale, alone, oddWeek: odd } = data();
    const weekStart = {
      field: 'weekStart' as const,
      label: m['household-setup.week-start'](),
      options: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
        value: String(day),
        words: weekdayName(day, locale),
      })),
      problem: m['plan-settings.invalid-week-start'](),
      hint: oddWeek ? m['plan-settings.odd-week'](oddWeek) : m['plan-settings.week-start-hint'](),
    };
    const draft = {
      field: 'draft' as const,
      label: alone ? m['plan-settings.draft-alone']() : m['plan-settings.draft'](),
      options: draftChoices.map((hours) => ({
        value: String(hours),
        words: m['plan-settings.days-before']({ days: hours / 24 }),
      })),
      problem: alone
        ? m['plan-settings.invalid-draft-alone']()
        : m['plan-settings.invalid-draft'](),
      hint: null,
    };
    const first = odd?.fixed ? [draft] : [weekStart, draft];
    if (alone) return first;
    return [
      ...first,
      {
        field: 'publish',
        label: m['plan-settings.publish'](),
        options: publishChoices.map((hours) => ({
          value: String(hours),
          words: m['plan-settings.day-before']({
            time: clockTime(`${String(24 - hours)}:00`, locale),
          }),
        })),
        problem: m['plan-settings.invalid-publish'](),
        hint: m['plan-settings.times-hint'](),
      },
      {
        field: 'rebalance',
        label: m['plan-settings.rebalance'](),
        options: (['fast', 'normal', 'slow'] as const).map((value) => ({
          value,
          words: rates[value](),
        })),
        problem: m['plan-settings.invalid-rebalance'](),
        hint: m['plan-settings.rebalance-hint'](),
      },
    ];
  });

  return {
    get choices() {
      return choices;
    },
    /** Which day weeks start on, why that can't change now, and from when it can, or null. */
    get fixedDay() {
      const { locale, settings, oddWeek: odd } = data();
      if (!oddWeek || !odd?.fixed) return null;
      return m['plan-settings.week-start-fixed']({
        ...oddWeek,
        day: weekdayName(settings.weekStart, locale),
        from: fullDay(odd.end, locale),
      });
    },
    /** A setting's value in words, to compare with what is in the form (ADR-0019 §5). */
    wordsOf: ({ options }: PlanChoice, value: string | number) =>
      options.find((option) => option.value === String(value))?.words ?? '',
  };
}
