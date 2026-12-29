import { planWeek, type HouseholdCalendar } from '../schedules/week';
import { isEligible, type Candidate, type TaskRules } from './eligibility';
import { allocationUnits, type PairedOccurrence, type PlannedOccurrence } from './units';

/** A task as the allocator sees it (ADR-0001 §1, §5). */
export interface AllocationTask extends TaskRules {
  id: string;
  /** In minutes. */
  duration: number;
  /** By member id, normalised around 1 (ADR-0003 §1). */
  burden: ReadonlyMap<string, number>;
  /** The task whose next occurrence goes to the same member. */
  linkedTo?: string;
}

/** A member as the allocator sees them (ADR-0001 §7). */
export interface AllocationMember extends Candidate {
  /** Ledger balance in points: positive when ahead (ADR-0002 §1). */
  balance: number;
  /** Points already assigned this week: 0 for a draft, the week's loads after publishing (ADR-0006 §3). */
  load: number;
  /** The tasks that come once in this plan and that they had the last two times (ADR-0040 §1). */
  hadTwice: ReadonlySet<string>;
}

export interface AllocationInput {
  /** Any day of the plan week. */
  week: Temporal.PlainDate;
  calendar: HouseholdCalendar;
  /** The household's rebalance rate (ADR-0002 §3). */
  rebalanceRate: number;
  members: readonly AllocationMember[];
  tasks: readonly AllocationTask[];
  occurrences: readonly PlannedOccurrence[];
  /**
   * All the occurrences links are worked out over, when `occurrences` are only some of them: with
   * those of earlier weeks, and after publishing the rest of the plan (ADR-0006 §3).
   */
  pairedAmong?: readonly PairedOccurrence[];
  /** Member ids by occurrence id, as a head pre-assigned them in the draft (ADR-0006 §2). */
  preAssigned: ReadonlyMap<string, string>;
  /** Member ids by occurrence id, for links from an occurrence assigned last week. */
  carried: ReadonlyMap<string, string>;
  /**
   * After publishing, who has or did an occurrence linked to `occurrence` that isn't allocated with
   * it, soonest first. The first who can take its unit gets it (ADR-0001 §7, clarification).
   */
  partners?: readonly { occurrence: string; member: string }[];
}

/**
 * Why an occurrence went where it did (ADR-0001 §7, step 7). The allocator gives all but the last,
 * which is an occurrence's reason once it moved from a member who can no longer do it after
 * publishing (ADR-0005 §3).
 */
export type Reason =
  | 'bound'
  | 'assigned by head'
  | 'linked'
  | 'only eligible member'
  | 'lowest relative load'
  | 'catching up'
  /** Whoever would have got it had it the last two times (ADR-0040 §1). */
  | 'someone else had it twice'
  | 're-allocated: member unavailable'
  /** Taken over in a swap the member accepted or proposed (ADR-0002 §5). */
  | 'swapped';

export interface Assignment {
  occurrence: string;
  member: string;
  /** The points charged: duration × the member's burden (ADR-0001 §5). */
  cost: number;
  reason: Reason;
}

/**
 * Why nobody has an occurrence, for the heads (ADR-0001 §7, clarification). The allocator gives all
 * but the last, which is for one a head took away from everyone in a draft (ADR-0006 §2).
 */
export type UnassignedCause =
  | 'nobody eligible'
  | 'bound member not eligible'
  | 'linked member not eligible'
  | 'unassigned by head';

export interface Allocation {
  /** Unit by unit, in time order. */
  assignments: Assignment[];
  unassigned: { occurrence: string; cause: UnassignedCause }[];
}

/**
 * Who does what this week (ADR-0001 §7 with its clarifications): head pre-assignments, links from
 * last week and units that go to a linked part's partner first, then bound units, then the rest,
 * most constrained and longest first, spread over the days, each to the eligible member with the
 * lowest relative load, not to one who had it the last two times if someone else can do it (ADR-0040
 * §1).
 */
export function allocate(input: AllocationInput): Allocation {
  const tasks = new Map(input.tasks.map((t) => [t.id, t]));
  const task = (id: string) => {
    const found = tasks.get(id);
    if (!found) throw new RangeError(`Unknown task ${id}`);
    return found;
  };
  const cost = (part: PlannedOccurrence, member: AllocationMember) => {
    const burden = task(part.task).burden.get(member.id);
    if (burden === undefined) throw new RangeError(`No burden for ${member.id} on ${part.task}`);
    return task(part.task).duration * burden;
  };
  const eligible = (member: AllocationMember, unit: readonly PlannedOccurrence[]) =>
    unit.every((part) =>
      isEligible(member, task(part.task), part.window, input.week, input.calendar),
    );

  const links = new Map(input.tasks.flatMap((t) => (t.linkedTo ? [[t.id, t.linkedTo]] : [])));
  const units = allocationUnits(input.occurrences, links, input.pairedAmong);
  const order = new Map(units.flat().map((part, index) => [part.id, index]));
  const load = new Map(input.members.map((m) => [m.id, m.load]));
  const result: Allocation = { assignments: [], unassigned: [] };

  const give = (unit: readonly PlannedOccurrence[], member: AllocationMember, reason: Reason) => {
    for (const part of unit) {
      const charged = cost(part, member);
      load.set(member.id, (load.get(member.id) ?? 0) + charged);
      result.assignments.push({ occurrence: part.id, member: member.id, cost: charged, reason });
    }
  };
  const leave = (unit: readonly PlannedOccurrence[], cause: UnassignedCause) => {
    for (const part of unit) result.unassigned.push({ occurrence: part.id, cause });
  };
  const member = (id: string | undefined) => input.members.find((m) => m.id === id);

  // For each part with bound members, who they are: the unit can only go to someone in all of them.
  const boundTo = (unit: readonly PlannedOccurrence[]) =>
    unit.flatMap((part) => {
      const members = [...task(part.task).constraints].filter(([, c]) => c === 'bound');
      return members.length ? [new Set(members.map(([id]) => id))] : [];
    });
  const isBound = (unit: readonly PlannedOccurrence[]) => boundTo(unit).length > 0;
  const candidates = (unit: readonly PlannedOccurrence[]) =>
    input.members.filter((m) => eligible(m, unit) && boundTo(unit).every((ids) => ids.has(m.id)));

  // Step 3 and the clarification: what heads placed, and links carried over from last week.
  const open: PlannedOccurrence[][] = [];
  for (const unit of units) {
    const byHead = unit.find((part) => input.preAssigned.has(part.id));
    const carried = unit.find((part) => input.carried.has(part.id));
    if (byHead) {
      const anchor = input.preAssigned.get(byHead.id);
      for (const part of unit) {
        const chosen = member(input.preAssigned.get(part.id) ?? anchor);
        if (!chosen) throw new RangeError(`Unknown member for ${part.id}`);
        give([part], chosen, 'assigned by head');
      }
    } else if (carried) {
      const previous = member(input.carried.get(carried.id));
      if (previous && eligible(previous, unit)) give(unit, previous, 'linked');
      else leave(unit, 'linked member not eligible');
    } else {
      const able = candidates(unit);
      const partner = input.partners
        ?.filter(({ occurrence }) => unit.some(({ id }) => id === occurrence))
        .map((other) => able.find(({ id }) => id === other.member))
        .find((m) => m !== undefined);
      if (partner) give(unit, partner, 'linked');
      else open.push(unit);
    }
  }

  const seed = planWeek(input.week, input.calendar).start.toString();
  const duration = (unit: readonly PlannedOccurrence[]) =>
    unit.reduce((sum, part) => sum + task(part.task).duration, 0);
  // Steps 3 to 6: bound units first, then the rest, each sorted by fewest candidates, then longest.
  // Those alike in both go one of each day in turn, days and units in an order drawn for the week, so
  // that whoever has the least to do doesn't get all of the first days' (§7, clarification).
  const sorted = (list: PlannedOccurrence[][]) => {
    const turns = new Map<string, number>();
    return list
      .map((unit) => {
        const [first] = unit;
        const day = first?.date.toString() ?? '';
        return {
          unit,
          candidates: candidates(unit),
          duration: duration(unit),
          day,
          dayDrawn: hash(`${day}|${seed}`),
          drawn: hash(`${day}|${first?.task ?? ''}|${seed}`),
        };
      })
      .sort((a, b) => a.drawn - b.drawn)
      .map((item) => {
        const alike = `${String(item.candidates.length)}|${String(item.duration)}|${item.day}`;
        const turn = turns.get(alike) ?? 0;
        turns.set(alike, turn + 1);
        return { ...item, turn };
      })
      .sort(
        (a, b) =>
          a.candidates.length - b.candidates.length ||
          b.duration - a.duration ||
          a.turn - b.turn ||
          a.dayDrawn - b.dayDrawn,
      );
  };

  const score = (unit: readonly PlannedOccurrence[], m: AllocationMember, catchUp: boolean) => {
    let numerator = load.get(m.id) ?? 0;
    for (const part of unit) {
      numerator += cost(part, m);
    }
    if (catchUp) numerator += input.rebalanceRate * m.balance;
    return numerator / m.fairFraction;
  };
  const best = (
    unit: readonly PlannedOccurrence[],
    among: AllocationMember[],
    catchUp: boolean,
  ) => {
    const tie = (m: AllocationMember) => hash(`${seed}|${unit[0]?.task ?? ''}|${m.id}`);
    return among.reduce((winner, m) => {
      const difference = score(unit, m, catchUp) - score(unit, winner, catchUp);
      return difference < 0 || (difference === 0 && tie(m) < tie(winner)) ? m : winner;
    });
  };

  const queue = [...sorted(open.filter(isBound)), ...sorted(open.filter((u) => !isBound(u)))];
  for (const { unit, candidates: among } of queue) {
    const [first] = among;
    if (!first) {
      leave(unit, isBound(unit) ? 'bound member not eligible' : 'nobody eligible');
    } else if (isBound(unit)) {
      give(unit, best(unit, among, true), 'bound');
    } else if (among.length === 1) {
      give(unit, first, 'only eligible member');
    } else {
      const others = among.filter((m) => !unit.some((part) => m.hadTwice.has(part.task)));
      const allowed = others.length > 0 ? others : among;
      const winner = best(unit, allowed, true);
      if (best(unit, among, true) !== winner) {
        give(unit, winner, 'someone else had it twice');
      } else {
        const changed = best(unit, allowed, false) !== winner;
        give(unit, winner, changed ? 'catching up' : 'lowest relative load');
      }
    }
  }

  const position = (id: string) => order.get(id) ?? 0;
  result.assignments.sort((a, b) => position(a.occurrence) - position(b.occurrence));
  result.unassigned.sort((a, b) => position(a.occurrence) - position(b.occurrence));
  return result;
}

// FNV-1a, so ties go the same way every time: for the same week, task and member (step 6), and for the
// same week, day and task (step 4).
function hash(text: string) {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return value;
}
