import { stdoutLogger } from '@householdr/adapters';
import type { BetterAuthOptions } from 'better-auth';

/**
 * Has the auth library log through our logger, without values (SEC-3): what it reports can hold a
 * session's token or an e-mail address, in a text of its own as well as in a failed query. So a line
 * has only what is known to be safe: its level and, for an error, the name and PostgreSQL code of
 * what caused it.
 */
export const libraryLog: BetterAuthOptions['logger'] = {
  level: 'warn',
  log: (level, ...reported: unknown[]) => {
    const cause = reported.find((value) => value instanceof Error);
    // The logger writes an error's own message, but of its cause only the name and the code.
    const error = cause && new Error('The auth library reported an error', { cause });
    stdoutLogger()[level === 'error' ? 'error' : 'warn']('auth-library.reported', {}, error);
  },
};
