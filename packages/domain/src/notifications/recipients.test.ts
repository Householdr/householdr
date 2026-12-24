import { describe, expect, it } from 'vitest';
import { recipients, type Notifiable } from './recipients';

// Who hears of what (ADR-0014 §2, ADR-0006 §5, clarifications). Invented members (TEST-8).

const robin: Notifiable = { id: 'robin', role: 'head', hasAccount: true };
const sam: Notifiable = { id: 'sam', role: 'head', hasAccount: true };
const alex: Notifiable = { id: 'alex', role: 'adult', hasAccount: true };
const kim: Notifiable = { id: 'kim', role: 'child', hasAccount: true };
const jo: Notifiable = { id: 'jo', role: 'adult', hasAccount: false };
const household = [robin, sam, alex, kim, jo];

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
    expect(recipients({ kind: 'swap.proposed', to: 'alex' }, household, 'robin')).toEqual(['alex']);
    for (const kind of ['swap.accepted', 'swap.declined', 'swap.closed'] as const) {
      expect(recipients({ kind, from: 'robin' }, household, 'alex')).toEqual(['robin']);
    }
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
    // A head proposing for a profile without an account to themselves tells nobody.
    expect(recipients({ kind: 'swap.proposed', to: 'jo' }, household, 'robin')).toEqual([]);
    expect(recipients({ kind: 'swap.accepted', from: 'robin' }, household, 'robin')).toEqual([]);
  });
});
