import { nearDays, timeText } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** The time planned for something, as page data. */
interface TimeData {
  id: string;
  name: string;
  minutes: number;
}

/** What the insights page shows, as page data: a week by its first and last day, `YYYY-MM-DD`. */
export interface InsightsData {
  locale: string;
  alone: boolean;
  weeks: { start: string; last: string; minutes: number }[];
  /** A null name is for the tasks without an area. */
  areas: (Omit<TimeData, 'name'> & { name: string | null })[];
  tasks: TimeData[];
}

/** A list of times in words, with the minutes for their bars, of which `full` fill one. */
export interface ShownTimes {
  rows: { id: string; text: string; minutes: number; time: string }[];
  full: number;
}

/**
 * What the insights page needs besides its data (CODE-9): how much time each week, area and task
 * takes in words, with what fills a bar: the most of its list, whatever it is (ADR-0052 §1).
 */
export function useInsights(data: () => InsightsData) {
  const shown = (list: TimeData[]): ShownTimes => ({
    rows: list.map(({ id, name, minutes }) => ({
      id,
      text: name,
      minutes,
      time: timeText(minutes, data().locale),
    })),
    // A bar needs a length, also when nothing was planned.
    full: Math.max(1, ...list.map(({ minutes }) => minutes)),
  });
  const weeks = $derived(
    shown(
      data().weeks.map(({ start, last, minutes }) => ({
        id: start,
        name: nearDays({ first: start, last }, data().locale),
        minutes,
      })),
    ),
  );
  const areas = $derived(
    shown(data().areas.map((area) => ({ ...area, name: area.name ?? m['tasks.no-area']() }))),
  );
  const tasks = $derived(shown(data().tasks));
  const over = $derived(m['insights.over-weeks']({ count: data().weeks.length }));
  const words = $derived(
    data().alone
      ? { intro: m['insights.intro-alone'](), how: m['insights.how-alone']() }
      : { intro: m['insights.intro'](), how: m['insights.how']() },
  );

  return {
    get weeks() {
      return weeks;
    },
    get areas() {
      return areas;
    },
    get tasks() {
      return tasks;
    },
    get over() {
      return over;
    },
    get words() {
      return words;
    },
  };
}
