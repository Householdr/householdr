/** The cookie through which a test gives its own entries of What's new, as JSON (ADR-0032). */
export const testWhatsNewCookie = 'test-whats-new';

/** An entry as a test writes it, with its texts as they are. */
export interface TestWhatsNewEntry {
  number: number;
  date: string;
  title: string;
  text: string;
}

/** The entries in `cookie`, the value of `testWhatsNewCookie`. Only the test build calls it. */
export function testWhatsNew(cookie: string | undefined) {
  if (cookie === undefined) return undefined;
  return (JSON.parse(cookie) as TestWhatsNewEntry[]).map(({ title, text, ...entry }) => ({
    ...entry,
    title: () => title,
    text: () => text,
  }));
}
