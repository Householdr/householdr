// @ts-check
import e18e from '@e18e/eslint-plugin';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import js from '@eslint/js';
import json from '@eslint/json';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const domainIsPure = 'The domain package does no I/O: pass time, randomness and data in (CODE-5).';

/** A use case that changes something: it writes, or holds the household to. */
const changing =
  ":function:has(CallExpression[callee.object.name='tx'][callee.property.name=/^(insert|update|delete)$/], CallExpression[callee.name='holdHousehold'], CallExpression[callee.name='planningOf'][arguments.length=2])";

/** Who acts as the guard found them, given to a check or by another name. `self` acts on themself. */
const asFound = [
  "CallExpression > MemberExpression.arguments[object.name='context'][property.name='member']",
  "VariableDeclarator:not([id.name='self']) > MemberExpression.init[object.name='context'][property.name='member']",
];

/**
 * Which layer may import which (CODE-4, ADR-0008 §3, ADR-0023 §2). Exported for its test.
 */
export const boundaries = defineConfig(
  {
    files: ['packages/domain/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@householdr/*'],
              message: 'The domain package depends on nothing (CODE-4).',
            },
            { group: ['node:*'], message: domainIsPure },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['process', 'fetch', 'crypto', 'setTimeout', 'setInterval'].map((name) => ({
          name,
          message: domainIsPure,
        })),
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: domainIsPure },
        { object: 'Math', property: 'random', message: domainIsPure },
        { object: 'Temporal', property: 'Now', message: domainIsPure },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: ":matches(NewExpression, CallExpression)[callee.name='Date']",
          message:
            'Use Temporal, with the time passed in; Date only at the edges (CODE-5, CODE-18).',
        },
      ],
    },
  },
  {
    files: ['apps/worker/src/**'],
    ignores: ['**/*.test.ts', 'apps/worker/src/mail.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            ":matches(ObjectExpression > Property:matches([key.name='html'], [key.value='html']), AssignmentExpression > MemberExpression.left[property.name='html'])",
          message:
            'Write every e-mail with `mail()`: one layout, one place that escapes (ADR-0014 §6).',
        },
      ],
    },
  },
  {
    files: ['packages/{application,auth,db}/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='leftJoin'] CallExpression[callee.property.name=/^select/] > ObjectExpression > Property > ObjectExpression > Property:first-child:not([key.name='id'])",
          message:
            'Select the id first: Drizzle makes the whole object null when its first column is null, as if nothing was joined.',
        },
        ...asFound.map((selector) => ({
          selector: `${changing} ${selector}`,
          message:
            'Take `actor` from `holdHousehold`: `context.member` is who acted when the request came in (ADR-0017 §2).',
        })),
      ],
    },
  },
  {
    files: ['packages/db/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@householdr/*', '!@householdr/domain'],
              message: 'The db package depends only on domain (CODE-4).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/application/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@householdr/*', '!@householdr/domain', '!@householdr/db'],
              message: 'The application package depends only on domain and db (CODE-4).',
            },
            {
              group: ['svelte', 'svelte/*', '@sveltejs/*', '$app/*', '$env/*'],
              message: "Use cases don't know their caller (CODE-26).",
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'process',
          message:
            "Use cases don't read the environment; it comes in through the context (CODE-26).",
        },
      ],
    },
  },
  {
    files: ['packages/adapters/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@householdr/*', '!@householdr/domain', '!@householdr/application'],
              message:
                'Adapters implement the ports of the application package and depend on nothing else (CODE-4).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/auth/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@householdr/*',
                '!@householdr/db',
                '!@householdr/application',
                '!@householdr/adapters',
              ],
              message:
                'Sign-in sits between the application and the web app, over db (CODE-4, ADR-0023 §2).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/worker/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@householdr/*',
                '!@householdr/application',
                '!@householdr/adapters',
                '!@householdr/auth',
              ],
              message:
                'Jobs call use cases from the application package, with adapters for their ports, and auth for account e-mails (CODE-4, CODE-10, ADR-0023 §2).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '$app/forms',
              importNames: ['enhance'],
              message: "Use `enhance` from '#lib/enhance.js', which keeps the focus (UI-7).",
            },
          ],
          patterns: [
            {
              group: [
                '@householdr/*',
                '!@householdr/application',
                '!@householdr/adapters',
                '!@householdr/auth',
                '!@householdr/domain',
              ],
              message:
                'Routes call use cases from the application package, with adapters for their ports; domain only for previews (CODE-4, CODE-10).',
            },
          ],
        },
      ],
    },
  },
);

/**
 * A class given to a component stands beside its own, and which of the two wins is up to the style
 * sheet's order: one that replaces its own has to be important (UI-3). A button and a label have no
 * width of their own.
 */
export const replacedClasses = [
  { component: '/^(Button|Label)$/', sizes: '(m(in|ax)-)?h|m(in|ax)-w' },
  { component: '/^(Input|NativeSelect)$/', sizes: '(m(in|ax)-)?[hw]' },
].flatMap(({ component, sizes }) => {
  const given = `SvelteElement[name.name=${component}] > SvelteStartTag > SvelteAttribute[key.name='class']`;
  const own = `/(^|[\\s:])(${sizes}|size|p[belrstxy]?|gap|text|font|leading|wrap|bg|border|rounded)-[^\\s!]+(\\s|$)/`;
  return [
    ...[
      `SvelteLiteral[value=${own}]`,
      `Literal[value=${own}]`,
      `TemplateElement[value.raw=${own}]`,
    ].map((value) => ({
      selector: `${given} ${value}`,
      message: 'End a class that replaces one of the component’s own with `!` (UI-3).',
    })),
    {
      selector: `${given} > SvelteMustacheTag > Identifier`,
      message: 'Write the classes here, where the check for replaced ones sees them (UI-3).',
    },
  ];
});

/** The files ESLint lints as code; `package.json` files are linted as JSON. */
const code = ['**/*.{js,mjs,cjs,ts,mts,cts,tsx,svelte}'];

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/build/',
    '**/build-test/',
    '**/coverage/',
    '**/.svelte-kit/',
    '**/src/lib/paraglide/',
    '**/test-results/',
    '**/playwright-report/',
  ]),
  {
    files: code,
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      svelte.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.svelte'],
      },
    },
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
    // The Svelte compiler's warnings, accessibility ones included, are errors (ADR-0011 §8).
    rules: { 'svelte/valid-compile': 'error' },
  },
  // The focus ring is a shadow, which a contrast theme leaves out: `outline-hidden` draws an outline
  // in its place there, but around whatever has it, focused or not (ADR-0011 §3, §4).
  {
    files: ['apps/web/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...['Literal[value=X]', 'SvelteLiteral[value=X]', 'TemplateElement[value.raw=X]'].map(
          (selector) => ({
            selector: selector.replace('X', '/outline-none|(?<!focus-visible:)outline-hidden/'),
            message:
              'Use `focus-visible:outline-hidden`: a contrast theme then shows the focus (ADR-0011 §4).',
          }),
        ),
        ...replacedClasses,
      ],
    },
  },
  // Disabling a rule inline needs a reason (CODE-24).
  {
    files: code,
    extends: [comments.recommended],
    rules: { '@eslint-community/eslint-comments/require-description': 'error' },
  },
  // Non-null assertions are allowed in tests only (CODE-1).
  { files: ['**/*.test.ts'], rules: { '@typescript-eslint/no-non-null-assertion': 'off' } },
  // Lighter or native alternatives to dependencies and to older patterns, in code and in every
  // `package.json` (ADR-0008 §12, clarification).
  { files: code, extends: [e18e.configs.recommended] },
  // A test runs its patterns once, and an assertion reads better with its pattern in place.
  { files: ['**/*.test.ts', '**/*.e2e.ts'], rules: { 'e18e/prefer-static-regex': 'off' } },
  {
    files: ['**/package.json'],
    language: 'json/json',
    plugins: { json },
    extends: [e18e.configs.recommended],
  },
  boundaries,
  { files: code, extends: [svelte.configs.prettier, prettier] },
);
