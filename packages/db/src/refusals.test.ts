import { describe, expect, it } from 'vitest';
import { passes, refusedBy } from './refusals';

// Telling which constraint refused a write, as the driver reports it: on the error, or on an error
// it wraps (TEST-1).

describe('refusedBy', () => {
  const violation = { code: '23505', constraint: 'accounts_email_unique' };

  it('finds the named constraint on the error, or through its causes', () => {
    expect(refusedBy(violation, 'accounts_email_unique')).toBe(true);
    const wrapped = new Error('Failed query', { cause: new Error('again', { cause: violation }) });
    expect(refusedBy(wrapped, 'accounts_email_unique')).toBe(true);
  });

  it('answers no for another constraint, a check violation, or something that isn’t an object', () => {
    expect(refusedBy(violation, 'credentials_one_password')).toBe(false);
    const check = { code: '23514', constraint: 'members_former' };
    expect(refusedBy(new Error('Failed query', { cause: check }), 'accounts_email_unique')).toBe(
      false,
    );
    expect(refusedBy(new Error('no cause'), 'accounts_email_unique')).toBe(false);
    for (const thrown of [undefined, null, 'accounts_email_unique', 23505]) {
      expect(refusedBy(thrown, 'accounts_email_unique')).toBe(false);
    }
  });
});

describe('passes', () => {
  it('finds a deadlock, a serialisation failure or a lock not got in time, also as a cause', () => {
    for (const code of ['40P01', '40001', '55P03']) {
      expect(passes({ code })).toBe(true);
      expect(passes(new Error('Failed query', { cause: { code } }))).toBe(true);
    }
  });

  it('answers no for what would fail again', () => {
    for (const thrown of [{ code: '23505' }, new Error('no cause'), undefined, '40P01']) {
      expect(passes(thrown)).toBe(false);
    }
  });
});
