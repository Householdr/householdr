import { describe, expect, it } from 'vitest';
import { canForAccount, type Account, type AccountAction, type SignedIn } from './account';

// Account-level permissions, exhaustively (ADR-0017 §2 and §5). "Y" allows, "." denies.

const who: Record<'guardian' | 'pendingGuardian' | 'stranger', SignedIn> = {
  guardian: { account: 'g', twoFactor: true },
  /** A guardian whose account doesn't have two factors yet (ADR-0010 §3). */
  pendingGuardian: { account: 'g', twoFactor: false },
  stranger: { account: 's', twoFactor: true },
};
type Who = keyof typeof who;

// Columns: their own account, another adult's, a managed child's they're guardian of, and that
// child's after taking it over (ADR-0010 §7).
const accounts = (self: string): Account[] => [
  { id: self, managed: false, guardians: [] },
  { id: 'adult', managed: false, guardians: [] },
  { id: 'managed', managed: true, guardians: ['g'] },
  { id: 'grown', managed: false, guardians: ['g'] },
];
const row = (signedIn: SignedIn, action: AccountAction) =>
  accounts(signedIn.account)
    .map((account) => (canForAccount(signedIn, action, account) ? 'Y' : '.'))
    .join('');

const matrix: Record<AccountAction, Record<Who, string>> = {
  // ADR-0010 §6–§7, ADR-0018 §2, §6; guardians step back at take-over.
  'account.sessions': { guardian: 'Y.Y.', pendingGuardian: 'Y...', stranger: 'Y...' },
  // ADR-0010 §4, §7–§8: approving a device again is how a guardian recovers a managed account.
  'device.approve': { guardian: 'Y.Y.', pendingGuardian: 'Y...', stranger: 'Y...' },
  // A managed account's sign-in methods are its guardians' (ADR-0028 §3).
  'account.passkeys': { guardian: 'Y.Y.', pendingGuardian: 'Y...', stranger: 'Y...' },
  // Nobody changes another account's sign-in (ADR-0018 §2).
  'account.signIn': { guardian: 'Y...', pendingGuardian: 'Y...', stranger: 'Y...' },
  // Only the child takes over their managed account, never a guardian (ADR-0010 §7).
  'account.takeOver': { guardian: '....', pendingGuardian: '....', stranger: '....' },
  // Every guardian, also without two factors, as it only has something checked (ADR-0043 §3).
  'account.reportTakeOver': { guardian: '..Y.', pendingGuardian: '..Y.', stranger: '....' },
  // Only the person corrects their own name and culture, a child too (ADR-0012 §6).
  'account.details': { guardian: 'Y...', pendingGuardian: 'Y...', stranger: 'Y...' },
  // ADR-0014 §3, ADR-0010 §7.
  'account.notifications': { guardian: 'Y.Y.', pendingGuardian: 'Y...', stranger: 'Y...' },
  // On the device in hand, a child's too (ADR-0014 §3, clarification).
  'device.push': { guardian: 'Y...', pendingGuardian: 'Y...', stranger: 'Y...' },
  // Not a managed account's, by anyone (ADR-0012 §6, clarification).
  'account.export': { guardian: 'Y...', pendingGuardian: 'Y...', stranger: 'Y...' },
  // ADR-0012 §6, ADR-0010 §10.
  'account.delete': { guardian: 'Y.Y.', pendingGuardian: 'Y...', stranger: 'Y...' },
  // Its guardians keep it; an adult has none, nor does anyone correct their own (ADR-0012 §6).
  'account.birthDate': { guardian: '..Y.', pendingGuardian: '....', stranger: '....' },
  // Whoever links it is a head in that household too, which isn't checked here (ADR-0010 §9).
  'account.link': { guardian: '..Y.', pendingGuardian: '....', stranger: '....' },
  // ADR-0010 §9.
  'guardian.invite': { guardian: '..Y.', pendingGuardian: '....', stranger: '....' },
  // Any guardian can always step down (ADR-0018 §6).
  'guardian.stepDown': { guardian: '..YY', pendingGuardian: '..YY', stranger: '....' },
  // For oneself, and only with two factors (ADR-0010 §1, §3).
  'household.create': { guardian: 'Y...', pendingGuardian: '....', stranger: 'Y...' },
};

describe('canForAccount (ADR-0017 §2, ADR-0010 §9)', () => {
  for (const [action, rows] of Object.entries(matrix)) {
    it(action, () => {
      for (const [kind, expected] of Object.entries(rows)) {
        expect([kind, row(who[kind as Who], action as AccountAction)]).toEqual([kind, expected]);
      }
    });
  }

  it("leaves a managed account's own settings and data to its guardians, but its name, passkeys, push on a device and taking it over to the child", () => {
    const child: SignedIn = { account: 'managed', twoFactor: false };
    const own: Account = { id: 'managed', managed: true, guardians: ['g'] };
    const allowed = (Object.keys(matrix) as AccountAction[]).filter((action) =>
      canForAccount(child, action, own),
    );
    expect(allowed).toEqual([
      'account.sessions',
      'account.passkeys',
      'account.takeOver',
      'account.details',
      'device.push',
    ]);
  });
});
