import { describe, expect, it } from 'vitest';
import { inactivityDays } from './inactivity';

const on = (today: string) => inactivityDays(Temporal.PlainDate.from(today));
const inactive = (lastUsed: string, today: string) =>
  Temporal.PlainDate.compare(lastUsed, on(today).inactiveSince) <= 0;

describe('inactivity (ADR-0012 §5)', () => {
  it('begins 24 months after the last day of use, not a day sooner', () => {
    expect(inactive('2026-12-24', '2028-12-23')).toBe(false);
    expect(inactive('2026-12-24', '2028-12-24')).toBe(true);
  });

  it('never begins early around a leap day', () => {
    expect(inactive('2028-02-29', '2030-02-28')).toBe(false);
    expect(inactive('2028-02-29', '2030-03-01')).toBe(true);
    expect(inactive('2026-02-28', '2028-02-28')).toBe(true);
    expect(inactive('2026-03-01', '2028-02-29')).toBe(false);
  });

  it('leaves 30 whole days after the day of the warning, over a leap day too', () => {
    expect(on('2028-12-24').deletionDay.toString()).toBe('2029-01-24');
    expect(on('2028-02-10').deletionDay.toString()).toBe('2028-03-12');
    expect(on('2030-02-10').deletionDay.toString()).toBe('2030-03-13');
  });

  it('is warned of again a week after a warning that wasn’t sent', () => {
    expect(on('2028-12-24').warnAgainSince.toString()).toBe('2028-12-17');
  });
});
