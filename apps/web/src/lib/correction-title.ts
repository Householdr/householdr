import { m } from '#lib/paraglide/messages.js';
import type { Person } from '#lib/links.js';

/** What correcting someone's balance is called, for the button and the page it leads to. */
export const correctionTitle = ({ name, own }: Person) =>
  own ? m['correct-balance.title-own']() : m['correct-balance.title']({ name });
