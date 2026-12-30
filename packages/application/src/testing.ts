import {
  accountGuardians,
  accounts,
  areas,
  households,
  inHousehold,
  members,
  parentalConsents,
  passkeys,
  profileGuardians,
  tasks,
  type Database,
} from '@householdr/db';
import type {
  CatalogueArea,
  Language,
  Member,
  Role,
  StartChoice,
  TemplateKey,
} from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import { defaultFlags } from './flags/values';
import type { FlagKey } from './flags/registry';
import type { HouseholdContext } from './households/membership';
import { startHousehold } from './households/start-household';
import type {
  Clock,
  Flags,
  LogFields,
  Logger,
  Mail,
  Mailer,
  Push,
  PushContent,
  PushOutcome,
  PushTarget,
} from './ports';
import { addTask } from './tasks/add-task';

export { makeGrownAdultsIn } from './households/coming-of-age';

/** A mailer that keeps what it is asked to send, for use-case tests (TEST-11). */
export function recordingMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    send: (mail) => {
      sent.push(mail);
      return Promise.resolve();
    },
  };
}

/**
 * A push port that keeps what it is asked to send, and answers each with `outcome`, the endpoint's
 * own if given: for tests of delivery (TEST-11).
 */
export function recordingPush(
  outcome: PushOutcome | ((endpoint: string) => PushOutcome) = 'sent',
): Push & { sent: { to: PushTarget; content: PushContent }[] } {
  const sent: { to: PushTarget; content: PushContent }[] = [];
  return {
    sent,
    send: (to, content) => {
      sent.push({ to, content });
      return Promise.resolve(typeof outcome === 'function' ? outcome(to.endpoint) : outcome);
    },
  };
}

/**
 * Adds a child's managed account (ADR-0010 §7) with a passkey, guarded by the accounts `guardians`,
 * and returns its ID: with an address nothing can be sent to, which no test should ever see.
 */
export async function managedTestAccount(
  db: Database,
  {
    birthDate = '2014-03-02',
    guardians = [],
  }: { birthDate?: string; guardians?: readonly string[] } = {},
): Promise<string> {
  const unique = crypto.randomUUID();
  const [child] = await db
    .insert(accounts)
    .values({
      name: 'Mia',
      email: `${unique}@managed.invalid`,
      culture: 'en-BE',
      managed: true,
      birthDate,
    })
    .returning({ id: accounts.id });
  if (!child) throw new Error('No account');
  await db.insert(passkeys).values({
    userId: child.id,
    publicKey: 'a-key-no-device-holds',
    credentialID: unique,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  if (guardians.length > 0) {
    await db
      .insert(accountGuardians)
      .values(guardians.map((guardianId) => ({ childId: child.id, guardianId })));
  }
  return child.id;
}

/** One line a recording logger kept. */
export interface LogLine {
  level: 'info' | 'warn' | 'error';
  event: string;
  fields: LogFields;
}

/** A logger that keeps its lines, for tests of what is logged (TEST-11). */
export function recordingLogger(): Logger & { lines: LogLine[] } {
  const lines: LogLine[] = [];
  const at =
    (level: LogLine['level']) =>
    (event: string, fields: LogFields = {}) => {
      lines.push({ level, event, fields });
    };
  return { lines, info: at('info'), warn: at('warn'), error: at('error') };
}

/** A clock that stands still until a test moves it on (TEST-11). */
export function settableClock(start: Temporal.Instant): Clock & {
  advance: (by: Temporal.DurationLike) => void;
} {
  let now = start;
  return {
    now: () => now,
    advance: (by) => {
      now = now.add(by);
    },
  };
}

/** Flags at their registry defaults, except those a test sets (TEST-9). */
export function settableFlags(values: Partial<Record<FlagKey, boolean>> = {}): Flags {
  return { isOn: (flag) => values[flag] ?? defaultFlags.isOn(flag) };
}

/** Flags at their defaults, with release flag `released` on for household `household` alone (ADR-0015 §3). */
export const releasedFor = (household: string, released: FlagKey): Flags => ({
  isOn: (flag, asked) => (flag === released ? asked === household : defaultFlags.isOn(flag)),
});

/**
 * The parental consents kept in household `householdId`, as stored (ADR-0010 §9): for tests of
 * what a page has kept, which can't read the database themselves (CODE-4).
 */
export function keptConsents(db: Database, householdId: string) {
  return inHousehold(db, householdId, (tx) =>
    tx
      .select({
        givenAt: parentalConsents.givenAt,
        text: parentalConsents.text,
        language: parentalConsents.language,
      })
      .from(parentalConsents),
  );
}

/** The day household `householdId` was last opened, which no page shows (ADR-0012 §2). */
export async function lastOpenedOn(db: Database, householdId: string) {
  const [row] = await inHousehold(db, householdId, (tx) =>
    tx.select({ on: households.lastOpenedOn }).from(households),
  );
  return row?.on;
}

/** Makes `account` the only guardian of child profile `child`, as if it had added them. */
export function onlyGuardian(
  db: Database,
  { householdId, child, account }: { householdId: string; child: string; account: string },
) {
  return inHousehold(db, householdId, (tx) =>
    tx
      .update(profileGuardians)
      .set({ accountId: account })
      .where(eq(profileGuardians.memberId, child)),
  );
}

/** Makes account `account` a guardian of child `child` too. */
export function alsoGuardian(
  db: Database,
  { householdId, child, account }: { householdId: string; child: string; account: string },
) {
  return inHousehold(db, householdId, (tx) =>
    tx.insert(profileGuardians).values({ householdId, memberId: child, accountId: account }),
  );
}

/** Who a household's rows are written for in a test: its database and the household. */
interface InHousehold {
  db: Database;
  householdId: string;
}

/**
 * Makes task `taskId` a copy of `template` that follows its template's name, as adding it from the
 * catalogue does (ADR-0007 §6, ADR-0016 §6).
 */
export async function followTemplate(
  context: InHousehold,
  taskId: string,
  template: TemplateKey,
): Promise<void> {
  await inHousehold(context.db, context.householdId, (tx) =>
    tx.update(tasks).set({ name: null, template }).where(eq(tasks.id, taskId)),
  );
}

/**
 * The catalogue's area names in every language, as a page passes them in: the household's language
 * picks the names it reads its areas by (ADR-0007 §6, clarification). Invented for tests, apart
 * from the messages.
 */
export const areaNamesByLanguage: Record<Language, Record<CatalogueArea, string>> = {
  en: {
    kitchen: 'Kitchen',
    bathroom: 'Bathroom',
    'living-spaces': 'Living spaces',
    bedrooms: 'Bedrooms',
    laundry: 'Laundry',
    waste: 'Waste',
    outdoor: 'Outdoor',
    pets: 'Pets',
    admin: 'Admin',
  },
  nl: {
    kitchen: 'Keuken',
    bathroom: 'Badkamer',
    'living-spaces': 'Leefruimtes',
    bedrooms: 'Slaapkamers',
    laundry: 'Was',
    waste: 'Afval',
    outdoor: 'Buiten',
    pets: 'Huisdieren',
    admin: 'Administratie',
  },
  fr: {
    kitchen: 'Cuisine',
    bathroom: 'Salle de bains',
    'living-spaces': 'Pièces de vie',
    bedrooms: 'Chambres',
    laundry: 'Linge',
    waste: 'Déchets',
    outdoor: 'Extérieur',
    pets: 'Animaux',
    admin: 'Papiers',
  },
};

/** Adds the catalogue's area `area` to the household, following the reader, and gives its id. */
export async function catalogueArea(context: InHousehold, area: CatalogueArea): Promise<string> {
  const [row] = await inHousehold(context.db, context.householdId, (tx) =>
    tx
      .insert(areas)
      .values({ householdId: context.householdId, name: null, template: area })
      .returning({ id: areas.id }),
  );
  if (!row) throw new Error('No area');
  return row.id;
}

/**
 * How many connections to this database wait for another one's lock now: for tests that hold a row
 * until those they started wait for it, so that what overlaps is set, never left to chance (TEST-10).
 */
export async function lockWaits(db: Database): Promise<number> {
  const { rows } = await db.execute(
    sql`select pid from pg_stat_activity
    where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
  );
  return rows.length;
}

/**
 * Does `work` as the member of `context` while they are as `are` says: in the household itself too,
 * as whoever changes something is read again there (`holdHousehold`). Then they are as they were.
 */
export async function whileThey<Context extends HouseholdContext, Result>(
  context: Context,
  are: Partial<Omit<Member, 'id'>>,
  work: (context: Context) => Promise<Result>,
): Promise<Result> {
  const { db, householdId } = context;
  const member = { ...context.member, ...are };
  const its = eq(members.id, member.id);
  const set = (row: { role: Role; accountId: string | null; birthDate: string | null }) =>
    inHousehold(db, householdId, (tx) => tx.update(members).set(row).where(its));
  const [before] = await inHousehold(db, householdId, (tx) =>
    tx
      .select({ role: members.role, accountId: members.accountId, birthDate: members.birthDate })
      .from(members)
      .where(its),
  );
  if (!before) throw new Error('Not a member');
  const { role } = member;
  await set({
    role,
    accountId: member.hasAccount ? before.accountId : null,
    // A child has one, and nobody else.
    birthDate: role === 'child' ? '2014-05-01' : null,
  });
  try {
    return await work({ ...context, member });
  } finally {
    await set(before);
  }
}

/** Starts the household with one weekly task, which it needs to start (ADR-0007 §2, clarification). */
export async function startWithTask(context: HouseholdContext, when: StartChoice) {
  const task = { name: 'Oven', duration: 30, frequency: 'weekly', onMiss: 'roll over' };
  const added = await addTask(context, task);
  if (!added.ok) throw new Error(`No task: ${added.error}`);
  return startHousehold(context, { when });
}
