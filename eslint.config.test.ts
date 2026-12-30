import { ESLint } from 'eslint';
import svelte from 'eslint-plugin-svelte';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { boundaries, replacedClasses } from './eslint.config.js';

const eslint = new ESLint({
  cwd: import.meta.dirname,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    ...boundaries,
    ...svelte.configs.base,
    { files: ['**/*.svelte'], rules: { 'no-restricted-syntax': ['error', ...replacedClasses] } },
  ],
});

async function ruleIds(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages.map((message) => message.ruleId) ?? [];
}

describe('layer boundaries (CODE-4, CODE-5, CODE-26)', () => {
  it.each([
    ['packages/domain/src/x.ts', "import '@householdr/db';"],
    ['packages/domain/src/x.ts', "import { readFile } from 'node:fs/promises';"],
    ['packages/db/src/x.ts', "import '@householdr/application';"],
    ['packages/application/src/x.ts', "import '@householdr/worker';"],
    ['packages/application/src/x.ts', "import '@householdr/adapters';"],
    ['packages/application/src/x.ts', "import '@householdr/auth';"],
    ['packages/auth/src/x.ts', "import '@householdr/worker';"],
    ['packages/adapters/src/x.ts', "import '@householdr/db';"],
    ['packages/adapters/src/x.ts', "import '@householdr/worker';"],
    ['packages/application/src/x.ts', "import { redirect } from '@sveltejs/kit';"],
    ['packages/application/src/x.ts', "import { env } from '$env/dynamic/private';"],
    ['apps/worker/src/x.ts', "import '@householdr/db';"],
    ['apps/worker/src/x.ts', "import '@householdr/domain';"],
    ['apps/web/src/routes/x.ts', "import '@householdr/db';"],
    // The app's own keeps the focus (UI-7).
    ['apps/web/src/routes/x.ts', "import { enhance } from '$app/forms';"],
  ])('%s rejects %s', async (filePath, code) => {
    expect(await ruleIds(filePath, code)).toEqual(['no-restricted-imports']);
  });

  it.each([
    ['packages/db/src/x.ts', "import '@householdr/domain';"],
    ['packages/application/src/x.ts', "import '@householdr/domain';"],
    ['packages/application/src/x.ts', "import '@householdr/db';"],
    ['packages/adapters/src/x.ts', "import '@householdr/application';"],
    ['packages/adapters/src/x.ts', "import '@householdr/domain';"],
    ['apps/worker/src/x.ts', "import '@householdr/application';"],
    ['apps/worker/src/x.ts', "import '@householdr/adapters';"],
    ['apps/worker/src/x.ts', "import '@householdr/auth';"],
    ['apps/web/src/routes/x.ts', "import '@householdr/adapters';"],
    ['apps/web/src/routes/x.ts', "import '@householdr/auth';"],
    ['packages/auth/src/x.ts', "import '@householdr/db';"],
    ['packages/auth/src/x.ts', "import '@householdr/application';"],
    ['packages/auth/src/x.ts', "import '@householdr/adapters';"],
    ['apps/web/src/routes/x.ts', "import '@householdr/application';"],
    ['apps/web/src/routes/x.ts', "import '@householdr/domain';"],
    ['apps/web/src/routes/x.ts', "import { applyAction } from '$app/forms';"],
  ])('%s allows %s', async (filePath, code) => {
    expect(await ruleIds(filePath, code)).toEqual([]);
  });

  it.each([
    ['Date.now()', 'no-restricted-properties'],
    ['new Date()', 'no-restricted-syntax'],
    ['Math.random()', 'no-restricted-properties'],
    ['Temporal.Now.instant()', 'no-restricted-properties'],
    ['process.env.X', 'no-restricted-globals'],
    ["fetch('https://example.org')", 'no-restricted-globals'],
    ['crypto.randomUUID()', 'no-restricted-globals'],
  ])('the domain package rejects %s', async (code, ruleId) => {
    expect(await ruleIds('packages/domain/src/x.ts', `${code};`)).toEqual([ruleId]);
  });

  it.each([
    ['{ take: { name: tasks.name } }', ['no-restricted-syntax']],
    ['{ take: { id: tasks.id, name: tasks.name } }', []],
    ['{ name: tasks.name }', []],
  ])('a query with a left join selecting %s gives %j', async (columns, rules) => {
    const query = `db.select(${columns}).from(swaps).innerJoin(plans, a).leftJoin(tasks, b).where(c);`;
    expect(await ruleIds('packages/application/src/x.ts', query)).toEqual(rules);
  });

  it.each([
    ['apps/worker/src/x.ts', 'send({ to, html });', ['no-restricted-syntax']],
    ['apps/worker/src/x.ts', "send({ to, 'html': page });", ['no-restricted-syntax']],
    ['apps/worker/src/x.ts', 'mail.html = page;', ['no-restricted-syntax']],
    ['apps/worker/src/x.ts', 'const { html } = mail; show(mail.html);', []],
    ['apps/worker/src/mail.ts', 'send({ to, html });', []],
  ])('in %s, an e-mail written as %s gives %j (ADR-0014 §6)', async (filePath, code, rules) => {
    expect(await ruleIds(filePath, code)).toEqual(rules);
  });

  it.each([
    ['await holdHousehold(tx, context); can(context.member, x);', ['no-restricted-syntax']],
    ['can(context.member, x); await tx.insert(tasks).values(y);', ['no-restricted-syntax']],
    ['await planningOf(tx, { lock: true }); mayDraft(context.member);', ['no-restricted-syntax']],
    ['const actor = context.member; await tx.delete(tasks);', ['no-restricted-syntax']],
    ['const { actor } = await holdHousehold(tx, context); can(actor, x);', []],
    ['await planningOf(tx); can(context.member, x);', []],
  ])('a use case that does %s gives %j (ADR-0017 §2)', async (body, rules) => {
    const useCase = `export const f = async (tx, context) => { ${body} };`;
    expect(await ruleIds('packages/application/src/x.ts', useCase)).toEqual(rules);
  });

  it('use cases cannot read the environment', async () => {
    expect(await ruleIds('packages/application/src/x.ts', 'process.env.X;')).toEqual([
      'no-restricted-globals',
    ]);
  });
});

describe('classes that replace a component’s own (UI-3)', () => {
  it.each([
    '<Input class="w-24" />',
    '<Input class="mt-2 sm:w-24" />',
    '<NativeSelect class="w-fit" />',
    '<Button class="px-0 underline">Go</Button>',
    `<Button class={[big && 'text-lg']}>Go</Button>`,
    '<Button class={classes}>Go</Button>',
    '<Label class="font-normal">Name</Label>',
  ])('%s is rejected', async (code) => {
    expect(await ruleIds('apps/web/src/x.svelte', code)).toEqual(['no-restricted-syntax']);
  });

  it.each([
    '<Input class="w-24!" />',
    '<Button class="mt-2 w-full self-start">Go</Button>',
    '<NativeSelect class="w-fit!" />',
    '<input class="w-24" />',
  ])('%s is accepted', async (code) => {
    expect(await ruleIds('apps/web/src/x.svelte', code)).toEqual([]);
  });
});
