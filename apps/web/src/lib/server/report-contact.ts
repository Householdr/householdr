import { reportContactOf, stdoutLogger } from '@householdr/adapters';

let found: { contact: string | null } | undefined;

/**
 * Where a page says to ask about a suspended account or a paused household (ADR-0018 §8,
 * clarifications), from the instance's settings: read as the server starts, which a wrong one stops.
 */
export function reportContact(): string | null {
  found ??= { contact: reportContactOf(process.env, stdoutLogger()) };
  return found.contact;
}
