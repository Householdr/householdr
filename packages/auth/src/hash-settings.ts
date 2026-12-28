/**
 * scrypt with 32 MiB of memory, three times over, as OWASP's password storage cheat sheet recommends
 * for that much (ADR-0010 §2). Node refuses 32 MiB unless `maxmem` is above it. The unit tests, which
 * hash thousands of times, replace this module (`vitest.setup.ts`); nothing else can change it.
 */
export const hashSettings = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
