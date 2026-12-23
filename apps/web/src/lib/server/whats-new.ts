import type { Cookies } from '@sveltejs/kit';
import { testWhatsNew, testWhatsNewCookie } from './forced-whats-new';

/** An entry of What's new: plain text, without links (ADR-0032). */
export interface WhatsNewEntry {
  /** One more than the entry before it, and never changed: accounts keep the newest they saw. */
  number: number;
  /** The day it was written for, `YYYY-MM-DD`. */
  date: string;
  title: () => string;
  text: () => string;
}

/**
 * The entries, newest first. A new one is a line at the top, with its messages:
 * `{ number: 1, date: '2027-01-31', title: m['whats-new.1-title'], text: m['whats-new.1-text'] }`.
 */
export const released: readonly WhatsNewEntry[] = [];

/** The number of the newest of `entries`, 0 without any. */
export const newestOf = (entries: readonly WhatsNewEntry[]) => entries[0]?.number ?? 0;

/**
 * The entries a request gets. In the test build, a test can give its own with a cookie, as it does
 * with flags; a production build doesn't contain that code at all.
 */
export const whatsNewEntries = (cookies: Pick<Cookies, 'get'>): readonly WhatsNewEntry[] =>
  import.meta.env.MODE === 'test'
    ? (testWhatsNew(cookies.get(testWhatsNewCookie)) ?? released)
    : released;
