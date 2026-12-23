import type { Logger } from '@householdr/application';

/** One address of a `mailto:` URI: something, an @, and something, without spaces. */
const mailAddress = /^[^\s@]+@[^\s@]+$/;

/**
 * Whether `contact` is something a link in an e-mail can open: a `mailto:` URI with an address, or
 * an `https:` URL with a host. A bare address or a `tel:` URI, which security.txt allows, isn't.
 */
function linkable(contact: string) {
  try {
    const url = new URL(contact);
    if (url.protocol === 'https:') return url.hostname !== '';
    if (url.protocol !== 'mailto:') return false;
    // Throws on a % that encodes nothing, which a URL may hold.
    const addresses = decodeURIComponent(url.pathname).split(',');
    return addresses.every((address) => mailAddress.test(address.trim()));
  } catch {
    return false;
  }
}

/**
 * Where the instance takes reports of a taken account (ADR-0018 §8, clarification), for the
 * app and its e-mails to link (.env.example): its abuse contact, which must be a link, so a wrong one
 * stops the web app and the worker as they start; else its security contact, when that is one; else none, and they say
 * to contact whoever runs the instance. The security contact is security.txt's and may be something
 * else, which is no reason to stop: that is logged once.
 */
export function reportContactOf(
  env: Record<string, string | undefined>,
  logger: Pick<Logger, 'warn'>,
): string | null {
  const abuse = env.ABUSE_CONTACT;
  if (abuse) {
    if (linkable(abuse)) return abuse;
    throw new Error(
      'Set ABUSE_CONTACT to a mailto: URI with an address, or an https: URL (.env.example).',
    );
  }
  const security = env.SECURITY_CONTACT;
  if (!security) return null;
  if (linkable(security)) return security;
  logger.warn('contact.security-not-a-link');
  return null;
}
