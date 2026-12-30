import { describe, expect, it } from 'vitest';
import { afterSignIn, confirmFirst, onTheWayBack, signInFor } from './after-sign-in';

const household = '/households/0b6f4c1e-9d0a-4e57-8f43-2f7c1a5b9d3e';

/** The pages of a household and of the account, which signing in goes back to by their path. */
const ownPages = [
  household,
  `${household}/plan`,
  `${household}/tasks/one-off/6a1d2c3b-0f4e-4a5b-9c6d-7e8f9a0b1c2d/remove`,
  '/account',
  '/account/calendar',
  '/account/delete',
  '/account/former-households',
  '/account/language',
  '/security',
  '/notification-settings',
];

/** Everything else an address may say: other sites, however written, and other pages of ours. */
const elsewhere = [
  'https://example.com',
  '//example.com',
  '/\\example.com',
  '\\\\example.com',
  '/%2Fexample.com',
  '%2F%2Fexample.com',
  '/%5Cexample.com',
  '/\t/example.com',
  'javascript:alert(1)',
  ` ${household}`,
  `${household}\n`,
  `/${household}`,
  `https://example.com${household}`,
  `${household}//example.com`,
  `${household}/../../sign-up`,
  `${household}/%2e%2e/%2e%2e/sign-up`,
  `${household}\\plan`,
  `${household}/plan?week=1`,
  `${household}/plan#swaps`,
  `${household}/`,
  '/households/new',
  '/account/export',
  '/change-email',
  '/change-email/a-token',
  '/invitations/a-token',
  '/reset-password/a-token',
  '/unsubscribe/a-token',
  '/approve-device/ABCDEFGH',
  '/sign-in',
  // Only by its name: what the assistant asked is in a cookie (ADR-0053 §3).
  '/allow',
  '/allow?client_id=https://evil.example',
  'constructor',
  '',
];

describe('where signing in leads', () => {
  it.each([
    ['invitation', '/invitation'],
    ['guardian-invitation', '/guardian-invitation'],
    ['approve-device', '/approve-device'],
    ['allow', '/allow'],
    ...ownPages.map((path) => [path, path]),
    ...elsewhere.map((next) => [next, '/']),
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
    expect(onTheWayBack(step, from('/account'))).toBe(`${step}?next=/account`);
  });

  it.each(elsewhere)('passes nothing else on, such as “%s”', (next) => {
    expect(onTheWayBack('/sign-in', from(next))).toBe('/sign-in');
  });
});

describe('where a page sends someone to confirm it’s them', () => {
  it('has the way back to that page of a household (ADR-0010 §6)', () => {
    const page = `${household}/members/6a1d2c3b-0f4e-4a5b-9c6d-7e8f9a0b1c2d/delete`;
    const address = confirmFirst('delete-profile', page);
    expect(address).toBe(`/security?confirm=delete-profile&next=${page}`);
    expect(afterSignIn(new URL(address, 'https://householdr.example.org'))).toBe(page);
  });

  it.each(elsewhere)('has none to anything else, such as “%s”', (path) => {
    expect(confirmFirst('head-role', path)).toBe('/security?confirm=head-role');
  });
});

describe('where opening a page signed out leads', () => {
  it.each(ownPages)('is the sign-in page with the way back, for %s', (path) => {
    const url = new URL(signInFor(path), 'https://householdr.example.org');
    expect(url.pathname).toBe('/sign-in');
    expect(afterSignIn(url)).toBe(path);
  });

  it.each(elsewhere)('is the sign-in page alone, for “%s”', (path) => {
    expect(signInFor(path)).toBe('/sign-in');
  });
});
