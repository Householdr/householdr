import { expect, forceFlags, test } from './fixtures';

// The app can be installed on the home screen (ADR-0008 §7), which push on an iPhone or iPad needs:
// its manifest and icons are there for anyone, and name nothing but the app.

/** The width and height a PNG says it has, in its first chunk. */
const sizeOf = (png: Buffer) => [16, 20].map((at) => png.readUInt32BE(at)).join('x');

test('the app has what installing it needs, signed out', async ({
  page,
  context,
  baseURL,
  request,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  await page.goto('/sign-in');
  // As the browser itself reads it from the page, under the page's security policy (SEC-6).
  const browser = await context.newCDPSession(page);
  const { url, errors, data } = await browser.send('Page.getAppManifest');
  expect(url).toBe(new URL('/manifest.webmanifest', baseURL).href);
  expect(errors).toEqual([]);
  const manifest = JSON.parse(data ?? '') as { icons: { src: string; sizes: string }[] };
  expect(manifest).toMatchObject({ name: 'Householdr', start_url: '/', display: 'standalone' });

  // Every icon is a picture of the size it says.
  const appleIcon = page.locator('link[rel="apple-touch-icon"]');
  const icons = [
    ...manifest.icons,
    { src: (await appleIcon.getAttribute('href')) ?? '', sizes: '180x180' },
  ];
  expect(icons).toHaveLength(4);
  for (const { src, sizes } of icons) {
    const icon = await request.get(src);
    expect(icon.headers()['content-type'], src).toBe('image/png');
    expect(sizeOf(await icon.body()), src).toBe(sizes);
  }

  // The browser's tab takes the one it can show. SvelteKit makes their addresses whole.
  for (const [src, type] of [
    ['/favicon.svg', 'image/svg+xml'],
    ['/favicon.ico', /^image\/(x-icon|vnd\.microsoft\.icon)$/],
    ['/favicon-96x96.png', 'image/png'],
  ] as const) {
    await expect(page.locator(`link[rel="icon"][href$="${src}"]`)).toHaveCount(1);
    expect((await request.get(src)).headers()['content-type'], src).toMatch(type);
  }
});
