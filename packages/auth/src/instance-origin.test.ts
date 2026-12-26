import { expect, it } from 'vitest';
import { instanceOrigin } from './instance-origin';

it('refuses an origin with anything after the host (ADR-0021 §4)', () => {
  for (const origin of ['https://householdr.example.org', 'http://localhost:3000']) {
    expect(instanceOrigin(origin)).toBe(origin);
    for (const after of ['/', '/app', '?a=b', '#a']) {
      expect(() => instanceOrigin(`${origin}${after}`)).toThrow(
        'Set ORIGIN to an address with nothing after the host, not even a slash',
      );
    }
  }
  expect(() => instanceOrigin('householdr.example.org')).toThrow('Set ORIGIN to an address');
});
