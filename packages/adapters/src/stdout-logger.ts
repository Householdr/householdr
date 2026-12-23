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

/** An error's message, of the errors that have a text for one, as they all should. */
function messageOf(error: Error) {
  const message: unknown = error.message;
  return typeof message === 'string' ? message : '';
}

/**
 * The code of a PostgreSQL error (SQLSTATE), as `40P01` for a deadlock, or of the system's own, as
 * `ECONNREFUSED`; not Node's `ERR_…`, whose name says enough.
 */
const knownCode = /^(?:[0-9A-Z]{5}|E(?!RR_)[A-Z0-9_]+)$/;

/** The known codes of `error` and of the errors it gathers, such as one per address tried. */
function codesOf(error: Error): LogFields {
  const gathered: unknown[] = error instanceof AggregateError ? error.errors : [];
  const codes = [error, ...gathered].flatMap((each) =>
    each instanceof Error &&
    'code' in each &&
    typeof each.code === 'string' &&
    knownCode.test(each.code)
      ? [each.code]
      : [],
  );
  return codes.length > 0 ? { code: [...new Set(codes)].join(', ') } : {};
}

/**
 * What first caused `error`, down its chain of causes: its name, if it is another error, and its
 * code. Never its message or detail, which can hold a row's values.
 */
function rootCause(error: Error): LogFields {
  let root = error;
  const seen = new Set<unknown>([error]);
  while (root.cause instanceof Error && !seen.has(root.cause)) {
    root = root.cause;
    seen.add(root);
  }
  return { ...(root === error ? {} : { cause: root.name }), ...codesOf(root) };
}

/** What a stack starts with, before the message: the error's name, and Node's code if it has one. */
const stackName = /^[\w$.]+(?: \[\w+\])?/;

/** A line of a stack with its file and line; the column isn't kept. */
const stackFrame = /^\s+at (?:.* \()?(\S+:\d+):\d+\)?$/;

/**
 * The file and line of each of `error`'s stack frames. The stack starts with the message, which can
 * hold anything, also what looks like a frame: without exactly that message in its place, there is
 * no telling where the frames start, so there are none.
 */
function framesOf(error: Error): string[] {
  const stack: unknown = error.stack;
  if (typeof stack !== 'string') return [];
  const message = messageOf(error);
  const afterName = stack.replace(stackName, '');
  const start = `${message && `: ${message}`}\n`;
  if (!afterName.startsWith(start)) return [];
  return afterName
    .slice(start.length)
    .split('\n')
    .flatMap((frame) => {
      const place = stackFrame.exec(frame)?.[1];
      return place ? [place] : [];
    });
}

/**
 * The logger of the app and the worker: one JSON object per line on stdout (ADR-0008 §13), with
 * the time, the level, the event and its scrubbed fields. An error is logged by its name, its
 * message, what caused it and where it was thrown.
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
              message: withoutEmail(withoutParameters(messageOf(error))),
              ...rootCause(error),
              stack: framesOf(error),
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
