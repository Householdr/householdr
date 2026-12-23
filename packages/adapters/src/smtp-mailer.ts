import type { Mailer } from '@householdr/application';
import { createTransport } from 'nodemailer';

export interface SmtpSettings {
  host: string;
  port: number;
  /** Absent for a local test server without accounts, such as Mailpit. */
  auth?: { user: string; password: string };
  /** The sender, such as `Householdr <householdr@example.org>`. */
  from: string;
  /** Refuse to send unless the connection is encrypted. Off only for a local test server. */
  requireTls: boolean;
}

/** A code such as nodemailer's `EENVELOPE`: one word. */
const plainWord = /^\w+$/;

/**
 * An error to throw in place of nodemailer's, with only its code and the number the server
 * answered, for whoever runs the worker (SEC-3, SEC-10).
 */
function notSent(error: unknown) {
  const { code, responseCode } = Object(error) as { code?: unknown; responseCode?: unknown };
  const answer =
    typeof responseCode === 'number' ? ` The server answered ${String(responseCode)}.` : '';
  return Object.assign(new Error(`The e-mail could not be sent.${answer}`), {
    ...(typeof code === 'string' && plainWord.test(code) && { code }),
  });
}

/**
 * The mailer of ADR-0014 §7: SMTP to the transactional e-mail provider, or to the self-hoster's own
 * server. Messages carry only what the caller wrote: no tracking, and no file or URL is ever read
 * to build them. One that fails says why by a code and a number, never in the server's words.
 */
export function smtpMailer(settings: SmtpSettings): Mailer {
  const transport = createTransport({
    host: settings.host,
    port: settings.port,
    // Port 465 speaks TLS from the first byte (RFC 8314); other ports upgrade with STARTTLS.
    secure: settings.port === 465,
    requireTLS: settings.requireTls,
    auth: settings.auth && { user: settings.auth.user, pass: settings.auth.password },
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    send: async (mail) => {
      try {
        await transport.sendMail({
          from: settings.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          // A link only, without List-Unsubscribe-Post (ADR-0014 §6, clarification).
          ...(mail.unsubscribe ? { list: { unsubscribe: mail.unsubscribe } } : {}),
        });
      } catch (error) {
        throw notSent(error);
      }
    },
  };
}
