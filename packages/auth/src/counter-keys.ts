import { createHmac, hkdfSync } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

/** What a count is for, and what it counts by. */
type CounterKind =
  | 'sign-in:email'
  | 'sign-in:address'
  | 'sign-in:account'
  | 'two-factor:code'
  | 'sign-ups:address'
  | 'sign-ups:link'
  | 'emails:hour'
  | 'emails:day'
  | 'email-changes:hour'
  | 'email-changes:day'
  | 'data-exports:hour'
  | 'data-exports:day'
  | 'guardian-requests:day'
  | 'guardian-invitations:day'
  | 'calendar-addresses:hour'
  | 'calendar-addresses:day'
  | 'access-keys:hour'
  | 'access-keys:day'
  | 'access-key-requests:hour'
  | 'token-requests:hour'
  | 'unknown-token-requests:minute'
  | 'invitations:day'
  | 'device-sign-in:device'
  | 'device-sign-in:address'
  | 'device-sign-in:codes'
  // Not counts, but kept the same way: what a request to sign in from another device is found by, and
  // what a browser is recognised by.
  | 'device-sign-in:code'
  | 'sign-in:browser';

/** The key a count is stored under, for one kind and value. */
export type CounterKey = (kind: CounterKind, value: string) => string;

/**
 * Keys counts by a keyed hash of what they count, never the e-mail or IP address itself
 * (ADR-0017 §5, clarification). The hash key is derived from the app's secret, for this use only.
 */
export function counterKeys(secret: string): CounterKey {
  const key = Buffer.from(hkdfSync('sha256', secret, '', 'householdr rate-limit counts', 32));
  return (kind, value) => createHmac('sha256', key).update(`${kind}\n${value}`).digest('base64url');
}

/** An IPv4 address written as an IPv6 one, `::ffff:192.0.2.1`. */
const ipv4Mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/**
 * The part of an IP address a count goes by: an IPv4 address whole, an IPv6 address by its /64
 * prefix, since one connection usually gets a whole /64 (ADR-0017 §5, clarification).
 */
export function addressPrefix(address: string): string {
  const mapped = ipv4Mapped.exec(address)?.[1];
  if (mapped && isIPv4(mapped)) return mapped;
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) throw new Error('Not an IP address.');
  const [head = '', tail] = address.toLowerCase().split('::');
  const groups = (part = '') => (part ? part.split(':') : []);
  const right = groups(tail);
  // An IPv4 address written at the end stands for two groups.
  const width = right.length + (right.at(-1)?.includes('.') ? 1 : 0);
  const left = groups(head);
  const all = [...left, ...Array<string>(8 - left.length - width).fill('0'), ...right];
  return `${all
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':')}::/64`;
}
