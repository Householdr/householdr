import { recordingLogger } from '@householdr/application/testing';
import { describe, expect, it, vi } from 'vitest';
import { passwordBreached } from './new-password';

describe('the most used passwords (ADR-0010 §2, clarification)', () => {
  it('are refused without asking anyone, whichever letters are capitals', async () => {
    const checkBreach = vi.fn(() => Promise.resolve('unknown' as const));
    const context = { checkBreach, logger: recordingLogger() };
    // The first and the last of the list, one from its middle and one with a sign.
    const used = ['!qaz2wsx#edc', 'zzzzzzzzzzzzzzzzzzzz', 'Iloveyou1234', 'Password@123'];
    for (const password of used) expect(await passwordBreached(context, password)).toBe(true);
    expect(checkBreach).not.toHaveBeenCalled();
    expect(context.logger.lines).toEqual([]);
  });

  it('are whole passwords: one that only holds one of them is accepted', async () => {
    const logger = recordingLogger();
    const others = ['passwordpassword of the kettle', ' passwordpassword', '', 'const mostUsed'];
    for (const password of others) expect(await passwordBreached({ logger }, password)).toBe(false);
  });
});
