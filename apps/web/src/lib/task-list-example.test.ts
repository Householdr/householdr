import { readTaskList } from '@householdr/domain';
import { expect, it } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { locales } from '#lib/paraglide/runtime.js';

// The example that the page shows in each language is one the app reads in full (ADR-0051 §1, §2).

const some: unknown = expect.any(String);

it.each(locales)('reads its own example in %s', (locale) => {
  expect(readTaskList(m['task-list.example']({}, { locale }))).toMatchObject({
    ok: true,
    tasks: [
      { area: some, repeat: { read: 'weekly' }, minutes: { read: 20 } },
      {
        area: some,
        repeat: { read: { count: 10, unit: 'weeks' } },
        minutes: { read: 45 },
      },
    ],
    leftOut: { headings: [], others: 0 },
  });
});
