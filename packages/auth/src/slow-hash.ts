import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { hashSettings } from './hash-settings';

/** The slow hash of `secret` with `salt`, made on another thread: 32 bytes in base64url. */
export const slowHash = (secret: string, salt: string) =>
  new Promise<string>((resolve, reject) => {
    scrypt(secret, salt, 32, hashSettings, (error, hash) => {
      if (error) reject(error);
      else resolve(hash.toString('base64url'));
    });
  });

/** However a device writes the same characters, such as an é, they are the same password. */
const same = (password: string) => password.normalize('NFKC');

/** What `password` is stored as: a salt of its own and its slow hash. */
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('base64url');
  return `${salt}:${await slowHash(same(password), salt)}`;
}

/** Whether `password` is the one stored as `hash`, compared in constant time. */
export async function verifyPassword({ hash, password }: { hash: string; password: string }) {
  const [salt = '', stored = ''] = hash.split(':');
  const expected = Buffer.from(stored);
  const typed = Buffer.from(await slowHash(same(password), salt));
  return expected.length === typed.length && timingSafeEqual(expected, typed);
}
