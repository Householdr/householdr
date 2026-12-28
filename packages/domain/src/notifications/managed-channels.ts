import type { ChannelChoice } from './preferences';

// Apart from the preferences, which hold times of day, made with `Temporal` as their module loads:
// not every browser we support has it (ADR-0011 §2), and a page needs only this list.

/** The choices a guardian has for a child's managed account (ADR-0014 §3). */
export const managedChannelChoices = ['push', 'app'] as const satisfies ChannelChoice[];
