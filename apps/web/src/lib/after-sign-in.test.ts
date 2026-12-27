import { describe, expect, it } from 'vitest';
import { afterSignIn, onTheWayBack } from './after-sign-in';

describe('where signing in leads', () => {
  it.each([
    ['invitation', '/invitation'],
    ['guardian-invitation', '/guardian-invitation'],
    ['approve-device', '/approve-device'],
    ['https://example.com', '/'],
    ['constructor', '/'],
    ['', '/'],
  ])('for %s, is %s', (next, page) => {
    expect(afterSignIn({ searchParams: new URLSearchParams({ next }) })).toBe(page);
  });
});

describe('another step of signing in', () => {
  const from = (next: string) => ({ searchParams: new URLSearchParams({ next }) });

  it('keeps the way back, beside what its address says already', () => {
    const step = '/sign-in/two-factor';
    expect(onTheWayBack(step, from('invitation'))).toBe(`${step}?next=invitation`);
    expect(onTheWayBack('?/code', from('approve-device'))).toBe('?/code&next=approve-device');
  });

  it.each(['https://example.com', '//example.com', '/security', 'constructor', ''])(
    'passes nothing else on, such as “%s”',
    (next) => {
      expect(onTheWayBack('/sign-in', from(next))).toBe('/sign-in');
    },
  );
});
