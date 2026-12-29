import { describe, expect, it } from 'vitest';
import { recipients, toldInstead, type Notifiable } from './recipients';

// Who hears of what (ADR-0014 §2, ADR-0006 §5, clarifications). Invented members (TEST-8).

const robin: Notifiable = { id: 'robin', role: 'head', hasAccount: true };
const sam: Notifiable = { id: 'sam', role: 'head', hasAccount: true };
const alex: Notifiable = { id: 'alex', role: 'adult', hasAccount: true };
const kim: Notifiable = { id: 'kim', role: 'child', hasAccount: true };
const jo: Notifiable = { id: 'jo', role: 'adult', hasAccount: false };
const household = [robin, sam, alex, kim, jo];
const guardians: ReadonlySet<string> = new Set();

describe('recipients (ADR-0014 §2)', () => {
  it('tells every head that a draft is ready, and nobody else', () => {
    expect(recipients({ kind: 'plan.drafted' }, household, undefined)).toEqual(['robin', 'sam']);
  });

  it('tells each member with an occurrence that the plan is published', () => {
    const assigned = new Set(['robin', 'alex', 'kim']);
    expect(recipients({ kind: 'plan.published', assigned }, household, undefined)).toEqual([
      'robin',
      'alex',
      'kim',
    ]);
  });

  it('tells each member whose plan changed', () => {
    const changed = new Set(['alex', 'kim', 'jo']);
    expect(recipients({ kind: 'plan.changed', changed }, household, 'robin')).toEqual([
      'alex',
      'kim',
    ]);
    // A head who moves a task of theirs to someone else isn't told of their own move.
    expect(
      recipients({ kind: 'plan.changed', changed: new Set(['robin', 'alex']) }, household, 'robin'),
    ).toEqual(['alex']);
  });

  it('tells the member a swap is proposed to, and its proposer once it is answered', () => {
    expect(
      recipients({ kind: 'swap.proposed', to: 'alex', guardians }, household, 'robin'),
    ).toEqual(['alex']);
    for (const kind of ['swap.accepted', 'swap.declined', 'swap.closed'] as const) {
      expect(recipients({ kind, from: 'robin' }, household, 'alex')).toEqual(['robin']);
    }
  });

  it('tells who answers for someone without an account: guardians here, or else heads (ADR-0047)', () => {
    const mia: Notifiable = { id: 'mia', role: 'child', hasAccount: false };
    const all = [...household, mia];
    const told = (to: string, by: string[], actor = 'kim') =>
      recipients({ kind: 'swap.proposed', to, guardians: new Set(by) }, all, actor);
    expect(told('mia', ['alex'])).toEqual(['alex']);
    expect(told('mia', ['alex', 'robin'])).toEqual(['robin', 'alex']);
    expect(told('mia', [])).toEqual(['robin', 'sam']);
    expect(told('mia', ['elsewhere'])).toEqual(['robin', 'sam']);
    expect(told('jo', [])).toEqual(['robin', 'sam']);
    // Never who made the offer, nor someone else in their place.
    expect(told('mia', ['alex'], 'alex')).toEqual([]);
    expect(told('mia', [], 'robin')).toEqual(['sam']);
    // A guardian hears nothing of an offer to a child with an account, who answers for themselves.
    expect(told('kim', ['alex'], 'robin')).toEqual(['kim']);
  });

  it('tells every head that a member is no longer in the household, but the one who removed them', () => {
    const ended = { kind: 'membership.ended' } as const;
    expect(recipients(ended, household, undefined)).toEqual(['robin', 'sam']);
    expect(recipients(ended, household, 'robin')).toEqual(['sam']);
  });

  it('tells every head that something waits for approval, but whoever logged it', () => {
    const waiting = { kind: 'completion.waiting' } as const;
    expect(recipients(waiting, household, 'kim')).toEqual(['robin', 'sam']);
    expect(recipients(waiting, household, 'robin')).toEqual(['sam']);
  });

  it('tells only the adult the last head named head as they left', () => {
    expect(recipients({ kind: 'head.named', member: 'alex' }, household, 'robin')).toEqual([
      'alex',
    ]);
  });

  it('tells the guardians of a profile that became an adult’s, but the head who made it one', () => {
    const guardians = new Set(['robin', 'alex']);
    expect(recipients({ kind: 'guardianship.ended', guardians }, household, 'robin')).toEqual([
      'alex',
    ]);
  });

  it('tells the other heads that one started deleting the household or restored it (ADR-0012 §6)', () => {
    for (const kind of ['deletion.started', 'deletion.restored'] as const) {
      expect(recipients({ kind }, household, 'robin')).toEqual(['sam']);
    }
  });

  it('tells the heads and the guardians, each once, that a child turned 18', () => {
    const guardians = new Set(['robin', 'alex']);
    const event = { kind: 'member.came-of-age', guardians } as const;
    expect(recipients(event, household, undefined).sort()).toEqual(['alex', 'robin', 'sam']);
  });

  it('tells only the adult a head asks to become head', () => {
    expect(recipients({ kind: 'head.proposed', member: 'alex' }, household, undefined)).toEqual([
      'alex',
    ]);
  });

  it('never tells the member whose own action it was', () => {
    expect(recipients({ kind: 'plan.drafted' }, household, 'robin')).toEqual(['sam']);
    const assigned = new Set(['robin', 'alex']);
    expect(recipients({ kind: 'plan.published', assigned }, household, 'robin')).toEqual(['alex']);
  });

  it('tells no profile without an account, who couldn’t read it', () => {
    const head = { ...robin, hasAccount: false };
    expect(recipients({ kind: 'plan.drafted' }, [head], undefined)).toEqual([]);
    const assigned = new Set(['jo']);
    expect(recipients({ kind: 'plan.published', assigned }, household, undefined)).toEqual([]);
    expect(recipients({ kind: 'swap.accepted', from: 'robin' }, household, 'robin')).toEqual([]);
  });
});

describe('toldInstead (ADR-0014 §2, clarification)', () => {
  const head = { id: 'head', role: 'head', hasAccount: true } as const;
  const parent = { id: 'parent', role: 'adult', hasAccount: true } as const;
  const child = { id: 'child', role: 'child', hasAccount: false } as const;
  const without = { hasAccount: false };

  it('gives the guardians with an account, whether they are heads or not', () => {
    const everyone = [head, parent, child];
    expect(toldInstead(everyone, new Set(['parent']))).toEqual(['parent']);
    expect(toldInstead(everyone, new Set(['parent', 'head']))).toEqual(['head', 'parent']);
  });

  it('gives the heads with an account if no guardian there has one', () => {
    const other = { ...head, id: 'other', ...without };
    const everyone = [head, other, parent, child];
    expect(toldInstead(everyone, new Set())).toEqual(['head']);
    expect(toldInstead(everyone, new Set(['elsewhere']))).toEqual(['head']);
    expect(toldInstead([head, { ...parent, ...without }, child], new Set(['parent']))).toEqual([
      'head',
    ]);
    expect(toldInstead([other, parent, child], new Set())).toEqual([]);
  });
});
