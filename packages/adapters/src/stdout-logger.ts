import type { LogFields, Logger } from '@householdr/application';

const secretKey = /password|passkey|token|secret|code|session|cookie|authorization|e-?mail/i;
const emailAddress = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[^\s@<>"'(),;:]+/g;

/**
 * Keeps a log line clear of what must never be logged (ADR-0017 §7, SEC-3): a field whose name
 * suggests a secret or an e-mail address is redacted, and any e-mail address in a value or an
 * error message is replaced. A second line of defence; lines should name accounts by ID anyway.
 */
export function scrub(fields: LogFields): LogFields {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      secretKey.test(key) ? '[redacted]' : typeof value === 'string' ? withoutEmail(value) : value,
    ]),
  );
}

function withoutEmail(text: string) {
  return text.replace(emailAddress, '[e-mail]');
}

const queryParameters = /(Failed query: [\s\S]*?)\nparams: [\s\S]*$/;

/** A failed query's message, from Drizzle, ends with its parameters, which can hold anything. */
function withoutParameters(message: string) {
  return message.replace(queryParameters, '$1');
}

/** The code of a PostgreSQL error (SQLSTATE), as `40P01` for a deadlock. */
const postgresCode = /^[0-9A-Z]{5}$/;

/**
 * What first caused `error`, down its chain of causes: its name and, from PostgreSQL, its code.
 * Never its message or detail, which can hold a row's values. Nothing for an error without a cause.
 */
function rootCause(error: Error): LogFields {
  let root = error;
  const seen = new Set<unknown>([error]);
  while (root.cause instanceof Error && !seen.has(root.cause)) {
    root = root.cause;
    seen.add(root);
  }
  if (root === error) return {};
  const code = 'code' in root && typeof root.code === 'string' ? root.code : '';
  return { cause: root.name, ...(postgresCode.test(code) ? { code } : {}) };
}

/**
 * The logger of the app and the worker: one JSON object per line on stdout (ADR-0008 §13), with
 * the time, the level, the event and its scrubbed fields. An error is logged by its name, its
 * message and what caused it.
 */
export function stdoutLogger(
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  now: () => Date = () => new Date(),
): Logger {
  const at =
    (level: 'info' | 'warn' | 'error') =>
    (event: string, fields: LogFields = {}, error?: unknown) => {
      const failure =
        error instanceof Error
          ? {
              error: error.name,
              message: withoutEmail(withoutParameters(error.message)),
              ...rootCause(error),
            }
          : error === undefined
            ? {}
            : { error: 'unknown' };
      // The line's own keys come last, so no field can stand in for them.
      write(
        JSON.stringify({ ...scrub(fields), ...failure, time: now().toISOString(), level, event }),
      );
    };
  return { info: at('info'), warn: at('warn'), error: at('error') };
}
