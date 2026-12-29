/** An account, as account-level permissions see it (ADR-0010 §6–§10). */
export interface Account {
  id: string;
  /**
   * A child's managed account, run by its guardians until the child takes it over (ADR-0010 §7).
   */
  managed: boolean;
  /** The accounts with parental responsibility for it; none for an adult (ADR-0010 §9). */
  guardians: readonly string[];
}

/** Whoever is signed in. */
export interface SignedIn {
  account: string;
  /** Guardian powers wait for two factors, like a head's (ADR-0010 §3). */
  twoFactor: boolean;
}

export type AccountAction =
  /** See sessions and devices, and sign one out (ADR-0010 §6–§7, ADR-0018 §2, §6). */
  | 'account.sessions'
  /**
   * Approve signing a device in: for a managed account only its guardians do, so a child can't let
   * a device in on their own (ADR-0010 §4, §7).
   */
  | 'device.approve'
  /** Add and remove passkeys, the only sign-in method of a managed account (ADR-0010 §2, §7). */
  | 'account.passkeys'
  /**
   * E-mail address, password, two factors and recovery codes, none of which a managed account has
   * (ADR-0010 §2–§3, §7, ADR-0018 §2, ADR-0030 §1).
   */
  | 'account.signIn'
  /** Take over their managed account from its guardians, from the consent age (ADR-0010 §7, §9). */
  | 'account.takeOver'
  /** Have the operator check with the child that they asked for that (ADR-0043 §3). */
  | 'account.reportTakeOver'
  /**
   * Their own name and culture, which only they correct, a child with an account too (ADR-0012
   * §6, ADR-0010 §1).
   */
  | 'account.details'
  /** ADR-0014 §3, ADR-0010 §7. */
  | 'account.notifications'
  /**
   * Turn push on or off for the device in hand, which only whoever holds it can, a child too
   * (ADR-0014 §3, §7, clarifications).
   */
  | 'device.push'
  /**
   * Download the account's data (ADR-0012 §6, ADR-0018 §2). Nobody downloads a managed account's: it
   * says more than its guardians may see (ADR-0012 §6, clarification).
   */
  | 'account.export'
  /** ADR-0010 §10, ADR-0012 §6, ADR-0018 §2. */
  | 'account.delete'
  /** Correct a child's birth date, which its guardians keep (ADR-0012 §6, clarification). */
  | 'account.birthDate'
  /** Link a child's account to their profile in another household (ADR-0010 §9). */
  | 'account.link'
  /** Invite another adult as co-guardian (ADR-0010 §9). */
  | 'guardian.invite'
  /** ADR-0010 §9, ADR-0018 §6. */
  | 'guardian.stepDown'
  /** Create a household, as its first head (ADR-0010 §1, ADR-0007 §2). */
  | 'household.create';

/**
 * Whether the signed-in account may act on `account` (ADR-0017 §2, ADR-0010 §9). These powers
 * belong to accounts, not households: a guardian acts for a child's managed account whatever
 * household the request is about, and nobody acts for another adult's account.
 */
export function canForAccount(who: SignedIn, action: AccountAction, account: Account): boolean {
  const self = who.account === account.id;
  const guardian = account.guardians.includes(who.account) && who.twoFactor;
  const forManaged = account.managed && guardian;
  switch (action) {
    case 'account.sessions':
    case 'account.passkeys':
      return self || forManaged;
    case 'account.details':
    case 'device.push':
      return self;
    case 'account.takeOver':
      return self && account.managed;
    case 'account.signIn':
    case 'account.export':
      return self && !account.managed;
    case 'device.approve':
    case 'account.notifications':
    case 'account.delete':
      return account.managed ? forManaged : self;
    case 'account.birthDate':
    case 'account.link':
    case 'guardian.invite':
      return forManaged;
    case 'account.reportTakeOver':
      // It only has something checked, so it needs no more than being signed in.
      return account.managed && account.guardians.includes(who.account);
    case 'guardian.stepDown':
      return account.guardians.includes(who.account);
    case 'household.create':
      // A head's account has two factors from the start, and a child's managed account creates
      // none (ADR-0010 §1, §3).
      return self && !account.managed && who.twoFactor;
  }
}
