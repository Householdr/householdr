import type { Mailer } from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale } from './lib/paraglide/runtime.js';
import { mail } from './mail';

/**
 * E-mails the operator that a child's taking over of `account` waits for their check, at the abuse
 * `contact` when that is an e-mail address (ADR-0043 §3): with the account's id only, and in English,
 * as nothing says what they read.
 */
export async function mailOperator(
  { mailer, reportContact }: { mailer: Mailer; reportContact?: string | null },
  account: string,
) {
  const to = addressOf(reportContact ?? null);
  if (to === null) return;
  const say = { locale: baseLocale };
  await mailer.send(
    mail(
      to,
      m['email.take-over-report.subject']({ account }, say),
      [
        m['email.take-over-report.done']({ account }, say),
        m['email.take-over-report.next']({}, say),
      ],
      baseLocale,
    ),
  );
}

/** The address or addresses of a `mailto:` contact, or null if it is something else. */
function addressOf(contact: string | null): string | null {
  if (!contact) return null;
  const url = new URL(contact);
  return url.protocol === 'mailto:' ? decodeURIComponent(url.pathname) : null;
}
