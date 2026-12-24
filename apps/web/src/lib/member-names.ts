import { listOf } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** A member a completion names: no id or name for one shown as a former member (ADR-0012 §6). */
export interface Named {
  id: string | null;
  name: string | null;
}

/** A member by name, the reader, `you`, as “you” (UI-21). */
export const memberName = ({ id, name }: Named, you: string) =>
  id === you ? m['plan.you']() : (name ?? m['plan.a-former-member']());

/** Members by name, as a list in `locale`. */
export const memberNames = (
  list: readonly Named[],
  { you, locale }: { you: string; locale: string },
) =>
  listOf(
    list.map((member) => memberName(member, you)),
    locale,
  );
