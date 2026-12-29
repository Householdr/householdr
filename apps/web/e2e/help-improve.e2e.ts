import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A head switches “Help improve Householdr” off and on again, and the activity log says that they
// changed it (ADR-0052 §5).

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head switches it off, and on again', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      const flags = { 'sign-in': true, onboarding: true };
      await forceFlags(context, baseURL, { ...flags, 'operator-figures': true });
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/settings`);
      const part = page.getByRole('region', { name: 'Help improve Householdr' });
      await expect(part).toContainText('This is on.');
      await expect(part).toContainText('Anyone in a household can also ask them to leave it out.');
      if (javaScriptEnabled) await expectAccessible(page, 'help improve, on');
      // What was typed in the settings above stays (UI-10), which needs JavaScript.
      const name = page.getByRole('textbox', { name: 'Household name' });
      if (javaScriptEnabled) await name.fill('Birch Court');
      await part.getByRole('button', { name: 'Switch off' }).click();
      await expect(page.getByRole('status')).toHaveText(
        'Switched off: your household isn’t counted any more.',
      );
      await expect(part).toContainText('This is off');
      if (javaScriptEnabled) await expect(name).toHaveValue('Birch Court');
      await part.getByRole('button', { name: 'Switch on' }).click();
      await expect(page.getByRole('status')).toHaveText(
        'Switched on: your household can count from next month.',
      );
      if (javaScriptEnabled) {
        await page.getByRole('button', { name: 'Save the settings' }).click();
        await expect(page.getByRole('status')).toHaveText('The settings are saved.');
        await expect(name).toHaveValue('Birch Court');
      }
      await page.goto(`/households/${id}/activity`);
      await expect(
        page.getByText('You changed whether the household helps improve Householdr.'),
      ).toHaveCount(2);
      // Not while its flag is off (CODE-20).
      await forceFlags(context, baseURL, flags);
      await page.goto(`/households/${id}/settings`);
      await expect(part).toHaveCount(0);
    });
  });
}
