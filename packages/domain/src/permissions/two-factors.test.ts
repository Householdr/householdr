import { describe, expect, it } from 'vitest';
import {
  codeBeside,
  hasTwoFactors,
  mayRemovePasskey,
  mayTurnOffTotp,
  type SignInMethods,
} from './two-factors';

// Two factors for heads (ADR-0010 §3), for every combination of sign-in methods. "Y" yes, "." no.

/** Every combination, named by its letters: k(ey), p(assword), t(otp), or - for none. */
const combinations: Record<string, SignInMethods> = {};
for (const passkey of [false, true]) {
  for (const password of [false, true]) {
    for (const totp of [false, true]) {
      const name = `${passkey ? 'k' : '-'}${password ? 'p' : '-'}${totp ? 't' : '-'}`;
      combinations[name] = { passkey, password, totp };
    }
  }
}
const row = (check: (methods: SignInMethods) => boolean) =>
  Object.entries(combinations)
    .map(([name, methods]) => `${name}:${check(methods) ? 'Y' : '.'}`)
    .join(' ');

describe('hasTwoFactors (ADR-0010 §3, ADR-0037 §1)', () => {
  it('is TOTP with a password, and a passkey without one', () => {
    expect(row(hasTwoFactors)).toBe('---:. --t:. -p-:. -pt:Y k--:Y k-t:Y kp-:. kpt:Y');
  });
});

describe('codeBeside (ADR-0037 §1)', () => {
  it('is one from the app or a recovery code with TOTP, and a recovery code with only a passkey', () => {
    expect(
      Object.entries(combinations)
        .map(([name, methods]) => `${name}:${codeBeside(methods) ?? 'none'}`)
        .join(' '),
    ).toBe(
      '---:none --t:either -p-:none -pt:either k--:recovery k-t:either kp-:recovery kpt:either',
    );
  });
});

describe('codeBeside (ADR-0037 §1)', () => {
  it('is one from the app or a recovery code with TOTP, and a recovery code with only a passkey', () => {
    expect(
      Object.entries(combinations)
        .map(([name, methods]) => `${name}:${codeBeside(methods) ?? 'none'}`)
        .join(' '),
    ).toBe(
      '---:none --t:either -p-:none -pt:either k--:recovery k-t:either kp-:recovery kpt:either',
    );
  });
});

describe('mayTurnOffTotp (ADR-0010 §3)', () => {
  it('refuses a head without a passkey', () => {
    expect(row((methods) => mayTurnOffTotp(methods, true))).toBe(
      '---:. --t:. -p-:. -pt:. k--:Y k-t:Y kp-:Y kpt:Y',
    );
  });

  it('lets anyone else turn it off', () => {
    expect(row((methods) => mayTurnOffTotp(methods, false))).toBe(
      '---:Y --t:Y -p-:Y -pt:Y k--:Y k-t:Y kp-:Y kpt:Y',
    );
  });
});

describe('mayRemovePasskey (ADR-0010 §3, clarification)', () => {
  // Each combination is what the account is left with once the passkey is gone.
  it('refuses a head left with neither another passkey nor a password with TOTP', () => {
    expect(row((left) => mayRemovePasskey(left, true))).toBe(
      '---:. --t:. -p-:. -pt:Y k--:Y k-t:Y kp-:Y kpt:Y',
    );
  });

  it('lets anyone else remove one', () => {
    expect(row((left) => mayRemovePasskey(left, false))).toBe(
      '---:Y --t:Y -p-:Y -pt:Y k--:Y k-t:Y kp-:Y kpt:Y',
    );
  });
});
