import { describe, expect, it } from 'vitest';
import { afterSignIn } from './after-sign-in';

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
