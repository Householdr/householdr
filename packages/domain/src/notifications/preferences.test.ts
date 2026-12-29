import { describe, expect, it } from 'vitest';
import {
  areQuietHours,
  categoryOf,
  choiceFor,
  channelsWith,
  defaultPreferences,
  isChosen,
  managedCategories,
  managedPreferences,
  notificationCategories,
  withoutEmail,
} from './preferences';

// An account's notification preferences (ADR-0014 §3, §4, clarifications).

const time = (text: string) => Temporal.PlainTime.from(text);

describe('defaultPreferences (ADR-0014 §2–§5)', () => {
  it('pushes every category but the overview, keeps quiet from 21:30 to 07:30, and falls back to e-mail', () => {
    expect(defaultPreferences.channels).toEqual({
      'plan.published': 'push',
      reminders: 'push',
      'daily-overview': 'app',
      'plan.changed': 'push',
      swaps: 'push',
      'plan.drafted': 'push',
      approvals: 'push',
      head: 'push',
      'came-of-age': 'push',
    });
    expect(defaultPreferences.quietHours.start.toString()).toBe('21:30:00');
    expect(defaultPreferences.quietHours.end.toString()).toBe('07:30:00');
    expect(defaultPreferences.emailFallback).toBe(true);
    expect(defaultPreferences.weekSummarySince).toBeNull();
    expect(defaultPreferences.overviewAt.toString()).toBe('07:30:00');
  });
});

describe('categoryOf (ADR-0014 §2, §3)', () => {
  it('chooses each kind by its row of the catalogue, one row for every swap notification', () => {
    expect(categoryOf('plan.published')).toBe('plan.published');
    expect(categoryOf('plan.drafted')).toBe('plan.drafted');
    expect(categoryOf('plan.changed')).toBe('plan.changed');
    expect(categoryOf('swap.proposed')).toBe('swaps');
    expect(categoryOf('swap.accepted')).toBe('swaps');
    expect(categoryOf('swap.declined')).toBe('swaps');
    expect(categoryOf('swap.closed')).toBe('swaps');
    expect(categoryOf('head.named')).toBe('head');
    expect(categoryOf('head.proposed')).toBe('head');
    expect(categoryOf('member.came-of-age')).toBe('came-of-age');
    expect(categoryOf('completion.waiting')).toBe('approvals');
    expect(categoryOf('reminder.due')).toBe('reminders');
    expect(categoryOf('daily.overview')).toBe('daily-overview');
  });

  it('leaves a member no longer in the household to the catalogue: in the app only (ADR-0018 §8)', () => {
    expect(isChosen('membership.ended')).toBe(false);
    expect(isChosen('guardianship.ended')).toBe(false);
    expect(isChosen('plan.changed')).toBe(true);
  });

  it('always pushes and e-mails that the household is being deleted or restored (ADR-0012 §6)', () => {
    const { channels } = defaultPreferences;
    expect(isChosen('deletion.started')).toBe(false);
    expect(choiceFor('deletion.started', { ...channels, head: 'app' })).toBe('push-and-email');
    expect(choiceFor('deletion.restored', { ...channels, head: 'app' })).toBe('push-and-email');
    expect(choiceFor('membership.ended', channels)).toBe('app');
    expect(choiceFor('head.named', { ...channels, head: 'email' })).toBe('email');
  });

  it('lists every category with a default, in the catalogue’s order', () => {
    expect(notificationCategories).toEqual([
      'plan.published',
      'reminders',
      'daily-overview',
      'plan.changed',
      'swaps',
      'plan.drafted',
      'approvals',
      'head',
      'came-of-age',
    ]);
    expect(Object.keys(defaultPreferences.channels).sort()).toEqual(
      notificationCategories.toSorted(),
    );
  });
});

describe('channelsWith (ADR-0014 §3, clarification)', () => {
  it('keeps what the account chose', () => {
    const chosen = {
      'plan.published': 'email',
      reminders: 'push',
      'daily-overview': 'email',
      'plan.changed': 'push-and-email',
      swaps: 'push',
      'plan.drafted': 'app',
      approvals: 'app',
      head: 'email',
      'came-of-age': 'app',
    } as const;
    expect(channelsWith(chosen)).toEqual(chosen);
  });

  it('gives a category the account hasn’t chosen for its catalogue default', () => {
    expect(channelsWith({ 'plan.published': 'push-and-email' })).toEqual({
      'plan.published': 'push-and-email',
      reminders: 'push',
      'daily-overview': 'app',
      'plan.changed': 'push',
      swaps: 'push',
      'plan.drafted': 'push',
      approvals: 'push',
      head: 'push',
      'came-of-age': 'push',
    });
    expect(channelsWith({})).toEqual(defaultPreferences.channels);
  });
});

describe('managedPreferences (ADR-0014 §3)', () => {
  it('keep a child’s notifications in the app until a guardian chooses push, without e-mail', () => {
    expect(new Set(Object.values(managedPreferences.channels))).toEqual(new Set(['app']));
    expect(managedPreferences.quietHours).toEqual(defaultPreferences.quietHours);
    expect(managedPreferences.emailFallback).toBe(false);
    expect(channelsWith({ reminders: 'push' }, managedPreferences)).toEqual({
      ...managedPreferences.channels,
      reminders: 'push',
    });
  });

  it('leave out what only heads get', () => {
    expect(managedCategories).toEqual([
      'plan.published',
      'reminders',
      'daily-overview',
      'plan.changed',
      'swaps',
    ]);
  });
});

describe('areQuietHours (ADR-0014 §3, clarification)', () => {
  it('takes any start and end that differ, across midnight too', () => {
    expect(areQuietHours({ start: time('21:30'), end: time('07:30') })).toBe(true);
    expect(areQuietHours({ start: time('13:00'), end: time('14:15') })).toBe(true);
    expect(areQuietHours({ start: time('23:59'), end: time('00:00') })).toBe(true);
  });

  it('refuses equal times, which could mean none or all day', () => {
    expect(areQuietHours({ start: time('07:30'), end: time('07:30') })).toBe(false);
  });
});

describe('withoutEmail (ADR-0014 §6, clarification)', () => {
  it('turns every e-mail choice off, the fallback and the weekly summary, and keeps the rest', () => {
    const before = {
      ...defaultPreferences,
      channels: {
        'plan.published': 'push-and-email',
        reminders: 'push',
        'daily-overview': 'email',
        'plan.changed': 'email',
        swaps: 'push',
        'plan.drafted': 'email',
        approvals: 'email',
        head: 'push-and-email',
        'came-of-age': 'email',
      } as const,
      emailFallback: true,
      weekSummarySince: Temporal.Instant.from('2026-10-08T08:00:00Z'),
    };
    expect(withoutEmail(before)).toEqual({
      ...before,
      channels: {
        'plan.published': 'push',
        reminders: 'push',
        'daily-overview': 'app',
        'plan.changed': 'app',
        swaps: 'push',
        'plan.drafted': 'app',
        approvals: 'app',
        head: 'push',
        'came-of-age': 'app',
      },
      emailFallback: false,
      weekSummarySince: null,
    });
    expect(withoutEmail(withoutEmail(before))).toEqual(withoutEmail(before));
  });
});
