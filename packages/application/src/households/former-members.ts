import { members } from '@householdr/db';
import { and, asc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

// Former members: those who left or were removed keep their record for the household's history,
// without an account, share or place in any plan (ADR-0005 §4, clarifications).

/** Whether a member is one of the household's now, not a former member. */
export const isCurrentMember = isNull(members.leftAt);

/**
 * A member's name as the household sees it, from `table`, `members` or an alias of it: none for a
 * former member, who shows as "Former member", unless they chose their name (ADR-0012 §6, ADR-0018
 * §2, clarifications).
 */
export const shownName = (
  table: { name: AnyPgColumn; leftAt: AnyPgColumn; showsName: AnyPgColumn } = members,
) =>
  sql<
    string | null
  >`case when ${table.leftAt} is null or ${table.showsName} then ${table.name} end`;

/** A member by the id and name they show: neither for one who shows as "Former member". */
export type Named = { id: string; name: string } | { id: null; name: null };

/** Member `id` as they show, by `name`, their `shownName`. */
export const named = ({ id, name }: { id: string; name: string | null }): Named =>
  name === null ? { id: null, name } : { id, name };

/**
 * The order of a list of members: by the name it shows, former members last. Those it shows alike
 * are in the fixed order of their ids.
 */
export const byShownName = () => [asc(shownName()), asc(members.id)];

/**
 * Whether a member is a former one whose profile a head may delete: they never had an account, and
 * nobody deleted it yet, which leaves it without a name (ADR-0012 §6, clarification).
 */
export const isDeletableFormer = and(
  isNotNull(members.leftAt),
  eq(members.hadAccount, false),
  isNull(members.formerAccountId),
  ne(members.name, ''),
);
