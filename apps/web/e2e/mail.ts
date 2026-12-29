import { expect } from '@playwright/test';

/**
 * Mailpit, the mail server the worker sends to during the end-to-end tests, on its default ports
 * (README). The tests read the e-mails from its API.
 */
export const mailServer = { smtp: { host: 'localhost', port: 41125 }, api: 'http://localhost:48125' };

/** Mailpit's search for the e-mails to `address`, and to any address that contains it. */
const toAddress = (address: string) =>
  `${mailServer.api}/api/v1/search?${new URLSearchParams({ query: `to:"${address}"` }).toString()}`;

/** Fails unless Mailpit answers, saying how to start it. */
export async function expectMailServer() {
  const response = await fetch(`${mailServer.api}/api/v1/info`).catch(() => undefined);
  if (!response?.ok) {
    throw new Error(`Start Mailpit for the end-to-end tests, at ${mailServer.api} (README).`);
  }
}

/** Deletes every e-mail to `address`, such as those of an earlier run. */
export async function forgetMail(address: string) {
  const response = await fetch(toAddress(address), { method: 'DELETE' });
  expect(response.ok).toBe(true);
}

/** The subjects of the e-mails to `address` that have arrived so far. */
export async function subjectsTo(address: string) {
  const { messages } = (await (await fetch(toAddress(address))).json()) as {
    messages: { Subject: string }[];
  };
  return messages.map((message) => message.Subject);
}

/** The text of the e-mail to `address` with `subject`, waiting for it to arrive. */
export async function mailTo(address: string, subject: string | RegExp) {
  let text: string | undefined;
  await expect
    .poll(
      async () => {
        const { messages } = (await (await fetch(toAddress(address))).json()) as {
          messages: { ID: string; Subject: string }[];
        };
        const found = messages.find((message) =>
          typeof subject === 'string' ? message.Subject === subject : subject.test(message.Subject),
        );
        if (!found) return undefined;
        const message = (await (
          await fetch(`${mailServer.api}/api/v1/message/${found.ID}`)
        ).json()) as { Text: string };
        text = message.Text;
        return text;
      },
      { message: `An e-mail to ${address}: ${String(subject)}`, timeout: 20_000 },
    )
    .toBeDefined();
  return text ?? '';
}

/** A link to sign up, in an e-mail's text. */
const signUpLinkPattern = /https?:\/\/\S+\/sign-up\/\S+/;

/** The link in the sign-up e-mail to `address`, waiting for it to arrive. */
export async function signUpLink(address: string) {
  const text = await mailTo(address, 'Confirm your e-mail address for Householdr');
  const link = signUpLinkPattern.exec(text)?.[0];
  if (!link) throw new Error(`No link in: ${text}`);
  return link;
}

/** A link to choose a new password, in an e-mail's text. */
const resetLinkPattern = /https?:\/\/\S+\/reset-password\/\S+/;

/** The link in the reset e-mail to `address`, waiting for it to arrive. */
export async function resetLink(address: string) {
  const text = await mailTo(address, 'Choose a new password for Householdr');
  const link = resetLinkPattern.exec(text)?.[0];
  if (!link) throw new Error(`No link in: ${text}`);
  return link;
}

/** The link to choose how to sign in, in the e-mail to `address` once the account is the child's own. */
export async function takenOverLink(address: string) {
  const text = await mailTo(address, 'Your Householdr account is your own now');
  const link = resetLinkPattern.exec(text)?.[0];
  if (!link) throw new Error(`No link in: ${text}`);
  return link;
}

/** A link to confirm a new address, in an e-mail's text. */
const emailChangeLinkPattern = /https?:\/\/\S+\/change-email\/\S+/;

/** The link in the e-mail to the new address `address`, waiting for it to arrive. */
export async function emailChangeLink(address: string) {
  const text = await mailTo(address, 'Confirm your new e-mail address for Householdr');
  const link = emailChangeLinkPattern.exec(text)?.[0];
  if (!link) throw new Error(`No link in: ${text}`);
  return link;
}

/** The subject of the e-mail that a child's account becomes their own, which names the day. */
const takeOverSubject = /^Your Householdr account becomes your own on /;

/** A link to stop taking a child's account over, in an e-mail's text. */
const stopTakeOverLinkPattern = /https?:\/\/\S+\/stop-take-over\/\S+/;

/** The link to stop it in the e-mail to the new address `address`, waiting for it to arrive. */
export async function stopTakeOverLink(address: string) {
  const text = await mailTo(address, takeOverSubject);
  const link = stopTakeOverLinkPattern.exec(text)?.[0];
  if (!link) throw new Error(`No link in: ${text}`);
  return link;
}

/** A morning e-mail's subject, which names the household and the day. */
const morningSubject = /: your morning e-mail for /;

/** A link to stop e-mails, in an e-mail's text. */
const unsubscribeLinkPattern = /https?:\/\/\S+\/unsubscribe\/\S+/;

/** The link to stop e-mails in the morning e-mail to `address`, waiting for it to arrive. */
export async function unsubscribeLink(address: string) {
  const text = await mailTo(address, morningSubject);
  const link = unsubscribeLinkPattern.exec(text)?.[0];
  if (!link) throw new Error(`No link in: ${text}`);
  return link;
}
