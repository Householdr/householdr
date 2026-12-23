/**
 * How many tasks the catalogue just added, as its page says in the address when it leads on
 * (`?added=3`, ADR-0007 §2); none otherwise.
 */
export function addedCount({ searchParams }: URL): number {
  const sent = searchParams.get('added');
  const count = Number(sent);
  return sent && Number.isSafeInteger(count) && count > 0 ? count : 0;
}
