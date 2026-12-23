import type { Member } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import { hears } from './hears';

const member = (role: Member['role'], twoFactor = false): Member => ({
  id: 'a-member',
  role,
  hasAccount: true,
  twoFactor,
});

describe('whose open pages hear of a change (ADR-0019 §1, clarification)', () => {
  it('is every member, for what every member sees', () => {
    for (const type of ['completion', 'plan', 'household'] as const) {
      for (const role of ['head', 'adult', 'child'] as const) {
        expect(hears(member(role), type)).toBe(true);
      }
    }
  });

  it('is only a head who may see drafts, for a draft (ADR-0006 §2)', () => {
    expect(hears(member('head', true), 'draft')).toBe(true);
    expect(hears(member('head'), 'draft')).toBe(false);
    expect(hears(member('adult', true), 'draft')).toBe(false);
    expect(hears(member('child'), 'draft')).toBe(false);
  });
});
