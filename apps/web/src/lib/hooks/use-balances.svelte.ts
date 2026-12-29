import { balancePoints, balanceWords } from '#lib/balance-points.js';
import { fullBar } from '#lib/balance-scale.js';
import { correctionReasonWords } from '#lib/correction-reasons.js';
import { nearDays } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { pastDayWords, type PastDayWords } from '#lib/past-day.js';
import type { Person } from '#lib/links.js';
import type { CorrectionReason, PastDay, RebalancePreset } from '@householdr/application';

/** What changed a balance, as page data: days as `YYYY-MM-DD`, whole points as numbers. */
type ChangeData =
  /** A week, by its first and last day. */
  | { kind: 'settlement'; start: string; last: string; change: number }
  /** A head's correction, by the day it was made; by nobody named for a former member. */
  | {
      kind: 'correction';
      id: string;
      day: string;
      when: PastDay;
      by: { id: string | null; name: string | null };
      reason: CorrectionReason;
      change: number;
    };

/**
 * A member's balance and its history, as page data: weeks as `YYYY-MM-DD`, whole points as numbers. A
 * former member who didn't choose their name has neither id nor name (ADR-0018 §2, clarification).
 */
export interface BalanceData {
  id: string | null;
  name: string | null;
  /** The former member's profile the reader may delete, if they may (ADR-0012 §6, clarification). */
  deletes?: string | null;
  balance: number;
  /** Newest first. */
  history: ChangeData[];
}

/** A member's balance as the page shows it, all in words. */
export interface ShownBalance {
  /** Tells it apart on the page: the member's, or its place in its list. */
  id: string;
  /** Their name, which says "you" for the reader, or "Former member". */
  heading: string;
  /** Whose it is, unless they chose to have no name here. */
  person: Person | undefined;
  /** The id of the profile the page links to for deleting it, or none. */
  deletes: string | null;
  /** In whole points, for its bar. */
  points: number;
  /** In words: how far ahead or behind. */
  balance: string;
  /** Newest first: a week, by its first day, or a correction, with when, by whom and why. */
  history: (
    | { id: string; week: string; correction?: never; change: string }
    | { id: string; correction: { day: PastDayWords; by: string; reason: string }; change: string }
  )[];
}

/** How fast the plans even balances out, by the household's rebalance rate (ADR-0002 §3). */
const rates: Record<RebalancePreset, () => string> = {
  fast: m['balances.rate-fast'],
  normal: m['balances.rate-normal'],
  slow: m['balances.rate-slow'],
};

/**
 * What the balances page needs besides its data (CODE-9): every member's balance, such as "-80
 * behind" (ADR-0049 §5), what fills its bar, and each week's and correction's change in whole points
 * with their sign, such as "-80 points" (ADR-0002 §6, clarification), and weeks, in the page's language with the account's conventions (ADR-0008 §6,
 * UI-22), and how fast this household evens balances out (§3); and the former members' frozen ones,
 * by name or as "Former member", as each chose (ADR-0005 §4, ADR-0018 §2, clarifications).
 */
export function useBalances(
  data: () => {
    you: string;
    locale: string;
    rebalance: RebalancePreset;
    members: BalanceData[];
    former: BalanceData[];
  },
) {
  /** Who corrected a balance (ADR-0002 §7), as "you" for the reader. */
  const correctedBy = ({ id, name }: { id: string | null; name: string | null }) => {
    if (name === null) return m['balances.corrected-by-former']();
    return id === data().you
      ? m['balances.corrected-by-you']()
      : m['balances.corrected-by']({ name });
  };
  const shown = (list: BalanceData[]): ShownBalance[] => {
    const { you, locale } = data();
    return list.map(({ id, name, deletes = null, balance, history }, place) => ({
      id: id ?? `former-${String(place)}`,
      deletes,
      person: name === null ? undefined : { name, own: id === you },
      heading:
        name === null
          ? m['balances.former-member']()
          : id === you
            ? m['household.you']({ name })
            : name,
      points: balance,
      balance: balanceWords(balance, locale),
      history: history.map((entry) => {
        const change = balancePoints(entry.change, locale);
        if (entry.kind === 'settlement') {
          const week = nearDays({ first: entry.start, last: entry.last }, locale);
          return { id: entry.start, week, change };
        }
        const day = pastDayWords(entry.when, entry.day, locale);
        const reason = correctionReasonWords[entry.reason]();
        return { id: entry.id, correction: { day, by: correctedBy(entry.by), reason }, change };
      }),
    }));
  };
  const members = $derived(shown(data().members));
  /** After the current members, the latest to leave first (ADR-0005 §4, clarifications). */
  const former = $derived(shown(data().former));
  /** What fills a member's bar; a former member has none, and doesn't count for it (ADR-0049 §5). */
  const full = $derived(fullBar(data().members.map(({ balance }) => balance)));
  const rate = $derived(rates[data().rebalance]());

  return {
    get members() {
      return members;
    },
    get former() {
      return former;
    },
    get full() {
      return full;
    },
    get rate() {
      return rate;
    },
  };
}
