import { expect, forceFlags, signIn, test } from './fixtures';

// Every page below the four of the menu says where it belongs (ADR-0049 §2).

const flags = {
  'sign-in': true,
  onboarding: true,
  'child-approval': true,
  'children-accounts': true,
};

test('each page below the menu has the pages above it, and fits 320 px at 200% (UI-16)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  const members = page.getByRole('list', { name: 'Members', exact: true });
  const kim = await members.getByRole('link', { name: /^Kim/ }).getAttribute('href');
  const member = kim?.split('/').at(-1) ?? '';
  const inside: [string, string[]][] = [
    ['activity', ['Household']],
    ['approvals', ['Household']],
    ['notifications', ['Household']],
    ['availability', ['Household']],
    [`availability/${member}`, ['Household', 'Who’s away']],
    ['leave', ['Household']],
    ['step-down', ['Household']],
    ['shares', ['Household']],
    ['settings/plan', ['Household', 'Household settings']],
    ['delete', ['Household', 'Household settings']],
    ['plan/ahead', ['Plan']],
    ['plan/extra', ['Plan']],
    ['tasks/calendar', ['Tasks']],
    [`members/${member}/remove`, ['Household', 'Kim']],
    [`members/${member}/delete`, ['Household', 'Kim']],
  ];
  const pages: [string, string[]][] = [
    ...inside.map(([path, above]): [string, string[]] => [`/households/${id}/${path}`, above]),
    ['/security', ['Household', 'Your account']],
    ['/children', ['Household', 'Your account']],
    ['/approve-device', ['Household', 'Your account', 'Security']],
  ];
  const trail = page.getByRole('navigation', { name: 'Breadcrumb' });
  await page.setViewportSize({ width: 1024, height: 768 });
  for (const [path, above] of pages) {
    await page.goto(path);
    await expect(page).toHaveURL(path);
    await expect(trail.getByRole('link'), path).toHaveText(above);
    const title = await page.getByRole('heading', { level: 1 }).textContent();
    await expect(trail.locator('[aria-current="page"]'), path).toHaveText(title?.trim() ?? '');
  }
  await page.setViewportSize({ width: 320, height: 640 });
  for (const [path] of pages) {
    await page.goto(path);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBe(320);
  }
});
