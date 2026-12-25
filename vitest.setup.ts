import { vi } from 'vitest';

// The tests sign in and make recovery codes thousands of times, so they hash as the app does but with
// the least work. `slow-hash.test.ts` checks the app's own settings.
vi.mock('./packages/auth/src/hash-settings', () => ({ hashSettings: { N: 2, r: 8, p: 1 } }));
