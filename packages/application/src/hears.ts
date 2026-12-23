import type { Change } from '@householdr/db';
import { can, type Member } from '@householdr/domain';

/**
 * Whether the open pages of `member` hear of a change of `type` in their household: of a draft, only
 * a head who may see drafts does (ADR-0006 §2, clarification; ADR-0019 §1, clarification).
 */
export const hears = (member: Member, type: Change['type']): boolean =>
  can(member, { action: type === 'draft' ? 'plan.draft' : 'household.view' });
