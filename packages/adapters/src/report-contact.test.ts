import { recordingLogger } from '@householdr/application/testing';
import { describe, expect, it } from 'vitest';
import { reportContactOf } from './report-contact';

describe('where reports go (ADR-0018 §8, clarification)', () => {
  it('is the abuse contact, else the security contact (ADR-0018 §8, clarification)', () => {
    const logger = recordingLogger();
    const abuse = 'mailto:abuse@example.org?subject=Account';
    const security = 'https://example.org/security';
    expect(reportContactOf({ ABUSE_CONTACT: abuse, SECURITY_CONTACT: security }, logger)).toBe(
      abuse,
    );
    expect(reportContactOf({ SECURITY_CONTACT: security }, logger)).toBe(security);
    expect(reportContactOf({ SECURITY_CONTACT: 'mailto:security@example.org' }, logger)).toBe(
      'mailto:security@example.org',
    );
    expect(reportContactOf({ ABUSE_CONTACT: '', SECURITY_CONTACT: '' }, logger)).toBeNull();
    expect(logger.lines).toEqual([]);
  });

  it('stops the app for an abuse contact that isn’t a link, as .env.example says', () => {
    const logger = recordingLogger();
    for (const wrong of [
      'abuse@example.org',
      'https:',
      'https://',
      'mailto:',
      'mailto:abuse',
      'mailto:100%@example.org',
      'tel:+3212345678',
    ]) {
      expect(() => reportContactOf({ ABUSE_CONTACT: wrong }, logger)).toThrow(
        'Set ABUSE_CONTACT to a mailto: URI with an address, or an https: URL (.env.example).',
      );
    }
  });

  it('isn’t a security contact that is no link, and says so once, without stopping', () => {
    // security.txt allows the first two (RFC 9116 §2.5.3); an e-mail can't link any of them.
    for (const other of [
      'security@example.org',
      'tel:+3212345678',
      'https:',
      'mailto:100%@example.org',
    ]) {
      const logger = recordingLogger();
      expect(reportContactOf({ SECURITY_CONTACT: other }, logger)).toBeNull();
      expect(logger.lines).toEqual([
        { level: 'warn', event: 'contact.security-not-a-link', fields: {} },
      ]);
    }
  });
});
