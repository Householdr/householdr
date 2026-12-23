/**
 * The instance's `SESSION_SECRET`, which signs session cookies and keys the counters of attempts
 * (ADR-0017 §5, §7; .env.example): a short one could be guessed. The error never repeats it.
 */
export function sessionSecret(secret: string): string {
  if (secret.length < 32) {
    throw new Error(
      'Set SESSION_SECRET to at least 32 characters. Generate one with: openssl rand -base64 32 ' +
        '(.env.example).',
    );
  }
  return secret;
}
