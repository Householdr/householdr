import { describe, expect, it } from 'vitest';
import { memberIntro, memberRow } from './member-detail.js';

const alex = {
  ...{ role: 'adult' as const, askedAsHead: false, invitable: false, invitationDaysLeft: null },
  account: { name: 'Alex Peeters', email: 'alex@example.org' },
  openable: true,
};
const joined = 'Joined as Alex Peeters, alex@example.org';

describe('who joined as a member, for a head (ADR-0010 §5)', () => {
  it('has the name and the address on their page, also while they are asked as head', () => {
    expect(memberIntro(alex)).toBe(`Adult · ${joined}`);
    expect(memberIntro({ ...alex, askedAsHead: true })).toBe(`Adult · ${joined}`);
  });

  it('has the address in their row, and the name too for whoever has no page', () => {
    expect(memberRow(alex)).toBe('Adult · alex@example.org');
    expect(memberRow({ ...alex, askedAsHead: true })).toBe('Adult · asked to become head');
    expect(memberRow({ ...alex, role: 'head', openable: false })).toBe(`Head · ${joined}`);
  });

  it('is only the role where the account isn’t sent, as to an adult', () => {
    expect(memberRow({ ...alex, account: null, openable: false })).toBe('Adult');
  });
});
