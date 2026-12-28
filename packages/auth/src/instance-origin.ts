/**
 * The instance's `ORIGIN`, which the links in its e-mails start with (.env.example): with anything
 * after the host, even a slash, they would lead nowhere.
 */
export function instanceOrigin(origin: string): string {
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new Error(
      'Set ORIGIN to an address with nothing after the host, not even a slash, such as ' +
        'https://householdr.example.org (.env.example).',
    );
  }
  return origin;
}
