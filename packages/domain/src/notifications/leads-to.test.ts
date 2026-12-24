import { describe, expect, it } from 'vitest';
import { leadsTo } from './leads-to';

describe('leadsTo (ADR-0014 §6, clarification)', () => {
  it('leads one about the membership or the heads to the household’s page', () => {
    expect(leadsTo('membership.ended')).toBe('household');
    expect(leadsTo('guardianship.ended')).toBe('household');
    expect(leadsTo('member.came-of-age')).toBe('household');
    expect(leadsTo('head.named')).toBe('household');
    expect(leadsTo('head.proposed')).toBe('household');
    expect(leadsTo('deletion.started')).toBe('household');
    expect(leadsTo('deletion.restored')).toBe('household');
  });

  it('leads one about what waits for approval to where heads approve it', () => {
    expect(leadsTo('completion.waiting')).toBe('approvals');
  });

  it('leads one about a plan or a swap in it to the plan', () => {
    for (const kind of [
      'plan.drafted',
      'plan.published',
      'plan.changed',
      'swap.proposed',
      'swap.accepted',
      'swap.declined',
      'swap.closed',
      'reminder.due',
    ] as const) {
      expect(leadsTo(kind)).toBe('plan');
    }
  });
});
