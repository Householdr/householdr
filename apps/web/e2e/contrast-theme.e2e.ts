import { expect, forceFlags, signIn, test } from './fixtures';

// In a contrast theme, as Windows has them, the browser leaves out shadows, and with them the ring
// that shows the focus: an outline takes its place (ADR-0011 §3, §4).

test('shows which control has the focus in a contrast theme', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  await page.emulateMedia({ forcedColors: 'active' });
  const you = page.getByRole('region', { name: 'Robin (you)' });
  for (const [control, width] of [
    // A select always has an outline as its ring.
    [you.getByLabel('Until the end of'), '3px'],
    [you.getByRole('button', { name: 'I can’t' }), '2px'],
    [you.getByLabel('First day'), '2px'],
  ] as const) {
    // Only then, or it wouldn't show where the focus is.
    await expect(control).toHaveCSS('outline-style', 'none');
    // By the keyboard, as only that shows it on a button.
    await control.press('Shift');
    await expect(control).toBeFocused();
    await expect(control).toHaveCSS('outline-style', 'solid');
    await expect(control).toHaveCSS('outline-width', width);
  }
});
