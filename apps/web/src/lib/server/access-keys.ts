import { accessKeysOf, unseenAccessKeys, type AccessKey } from '@householdr/auth';
import { authContext } from './auth';

/**
 * A key for one of someone's own tools as the pages show it, never with its secret; or a connection with
 * an assistant (ADR-0053 §1), whose name is the assistant's.
 */
const shown = ({ id, name, assistant, mayMark, madeOn, until }: AccessKey) => ({
  id,
  name,
  connection: assistant !== null,
  mayMark,
  madeOn: madeOn.toString(),
  until: until.toString(),
});

/**
 * The access keys of whoever is signed in (ADR-0025 §2); null for a child, who can't have one, and
 * while they are off.
 */
export async function accessKeysFor({ flags, session }: App.Locals) {
  if (!flags['access-keys'] || !session) return null;
  return (await accessKeysOf(await authContext(), session))?.map(shown) ?? null;
}

/** Those that the device of whoever is signed in hasn't shown yet, for the notice (§2). */
export async function newAccessKeys({ flags, session }: App.Locals) {
  if (!flags['access-keys'] || !session) return [];
  const unseen = await unseenAccessKeys(await authContext(), session);
  return unseen.map(({ id, name, assistant, mayMark }) => ({
    ...{ id, name, mayMark },
    connection: assistant !== null,
  }));
}
