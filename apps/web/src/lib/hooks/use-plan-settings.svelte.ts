import { draftChoices, publishChoices } from '@householdr/domain';
import { clockTime } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import type { PlanSettingsField, RebalancePreset } from '@householdr/application';

const rates: Record<RebalancePreset, () => string> = {
  fast: m['plan-settings.rate-fast'],
  normal: m['plan-settings.rate-normal'],
  slow: m['plan-settings.rate-slow'],
};

/** A setting: its label, its choices in words, and what to say when none of them was chosen. */
interface PlanChoice {
  field: PlanSettingsField;
  label: string;
  options: { value: string; words: string }[];
  problem: string;
  hint: string | null;
}

/**
 * The choices of how the household's weeks are planned, in words: when a plan is drafted and
 * published (ADR-0006 §2), and how fast balances even out (ADR-0002 §3), with times as `locale`
 * writes them. For someone `alone`, only when they see next week's plan: there is nobody to publish
 * it for or to even out with (ADR-0036 §2, §3).
 */
export function usePlanSettings(data: () => { locale: string; alone: boolean }) {
  const choices = $derived.by((): PlanChoice[] => {
    const { locale, alone } = data();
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
    if (alone) return [draft];
    return [
      draft,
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
    /** A setting's value in words, to compare with what is in the form (ADR-0019 §5). */
    wordsOf: ({ options }: PlanChoice, value: string | number) =>
      options.find((option) => option.value === String(value))?.words ?? '',
  };
}
