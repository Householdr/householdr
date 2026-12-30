import { askDataExport, dataExportOf } from '@householdr/application';
import {
  managedTestAccount,
  recordingMailer,
  settableFlags,
} from '@householdr/application/testing';
import { requestSignUp } from '@householdr/auth';
import {
  createTestAccount,
  testAccounts,
  testSignInContext,
  waitingAccountEmail,
} from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deliverAccountEmail, written } from './account-emails';
import { workQueues, type WorkerContext } from './index';
import { linksIn, tracks } from './testing';

// Account e-mails from the queue to the mailer (ADR-0014 §6, §7), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let context: WorkerContext &
  Pick<typeof test.context, 'queue'> & {
    mailer: ReturnType<typeof recordingMailer>;
  };
beforeAll(async () => {
  test = await testSignInContext();
  context = {
    ...test.context,
    mailer: recordingMailer(),
    flags: settableFlags(),
    push: null,
    origin: 'https://householdr.example.org',
  };
});
afterAll(() => test.close());

let next = 0;
const newAccount = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, {
    email,
    password: 'correct horse battery staple',
  });
  return { id, email };
};

/** The context, with a mailer whose server refuses every recipient, as `smtpMailer` says it. */
const refusing = () => ({
  ...context,
  mailer: {
    send: () =>
      Promise.reject(
        Object.assign(new Error('The e-mail could not be sent. The server answered 550.'), {
          code: 'EENVELOPE',
        }),
      ),
  },
});

describe('the password reset e-mail (ADR-0010 §8, ADR-0014 §6)', () => {
  const email = {
    kind: 'password-reset' as const,
    to: 'robin@example.org',
    link: 'https://householdr.example.org/reset-password/a-token?x=1&y=<2>',
  };

  it('says what was asked and how long the link works, as plain text', () => {
    const { to, subject, text } = written(email);
    expect(to).toBe('robin@example.org');
    expect(subject).toBe('Choose a new password for Householdr');
    expect(text).toBe(
      [
        'Someone asked to reset the password of your Householdr account. If you lost your passkey, you can add a new one with the same link. If your account has two-factor authentication or a passkey, you also need one of your recovery codes, or a code from your authenticator app.',
        `Choose a new password:\n${email.link}`,
        'The link works once, within 30 minutes.',
        'Wasn’t it you? Then ignore this e-mail: your password stays as it is.',
      ].join('\n\n'),
    );
  });

  it('has an HTML part with its language, its link escaped, and nothing that tracks', () => {
    const { html } = written(email);
    expect(html).toContain('<html lang="en"');
    expect(linksIn(html)).toContainEqual({ text: 'Choose a new password', link: email.link });
    expect(html).toContain(
      '<a href="https://householdr.example.org/reset-password/a-token?x=1&amp;y=&lt;2&gt;"',
    );
    expect(html).not.toMatch(tracks);
  });
});

describe('the sign-up e-mail (ADR-0010 §1, ADR-0014 §6)', () => {
  it('says what was asked and how long the link works', () => {
    const link = 'https://householdr.example.org/sign-up/a-token';
    const { to, subject, text, html } = written({
      kind: 'sign-up',
      to: 'kim@example.org',
      link,
      language: null,
    });
    expect(to).toBe('kim@example.org');
    expect(subject).toBe('Confirm your e-mail address for Householdr');
    expect(text).toBe(
      [
        'Someone asked to create a household on Householdr with this e-mail address.',
        `Confirm and continue:\n${link}`,
        'The link works for 30 minutes.',
        'Wasn’t it you? Then ignore this e-mail: nothing is created without the link.',
      ].join('\n\n'),
    );
    expect(linksIn(html)).toContainEqual({ text: 'Confirm and continue', link });
  });
});

describe('the password-changed e-mail (ADR-0010 §8)', () => {
  it('says the password was changed and every device signed out, with no link', () => {
    const { subject, text, html } = written({ kind: 'password-changed', to: 'robin@example.org' });
    expect(subject).toBe('Your Householdr password was changed');
    expect(text).toContain('every device was signed out');
    expect(text).toContain('Secure your e-mail account first');
    // Signing out other devices comes after the passkeys (ADR-0028 §2, clarification).
    expect(text).toContain(
      'remove any passkeys you don’t recognise, sign out all other devices and make new recovery codes.',
    );
    expect(html).not.toContain('<a ');
  });
});

describe('the password-set e-mail (ADR-0010 §2, ADR-0014 §2)', () => {
  it('says a new password was set, and what to do if it wasn’t you, with no link', () => {
    const { subject, text, html } = written({ kind: 'password-set', to: 'robin@example.org' });
    expect(subject).toBe('A new password was set for your Householdr account');
    expect(text).toContain('on its security page');
    expect(text).toContain('sign out all other devices');
    expect(text).not.toContain('every device was signed out');
    expect(html).not.toContain('<a ');
  });
});

describe('the e-mails to a child’s guardians (ADR-0014 §2, ADR-0018 §6)', () => {
  const link = 'https://householdr.example.org/children';
  const to = 'robin@example.org';

  it.each([
    ['child-device-approved', 'approved a new device', 'sign out the devices'],
    ['child-passkey-added', 'A passkey was just added', 'sign out the devices'],
    ['child-passkey-removed', 'A passkey was just removed', 'sign out the devices'],
    ['child-new-browser', 'just signed in with a passkey', 'sign out the devices'],
    ['child-unlinked', 'just unlinked', 'stay as they are'],
  ] as const)('%s: says what happened, and links to their devices', (kind, done, next) => {
    const { subject, text, html } = written({ kind, to, link });
    expect(subject).toContain('child');
    expect(text).toContain(done);
    expect(text).toContain(next);
    expect(html).toContain(`<a href="${link}"`);
  });

  it('guardians-asked: says that their answer is needed, not what is asked, who asks or of whom', () => {
    const { subject, text, html } = written({ kind: 'guardians-asked', to, link });
    expect(subject).toBe('Your answer is needed about your child in Householdr');
    expect(text).toContain('There’s a request about your child');
    expect(text).toContain('within 7 days. Without your answer, nothing changes');
    expect(text).not.toMatch(/delet|birth|name/);
    expect(html).toContain(`<a href="${link}"`);
  });

  it('child-removed: says what happened, without a link', () => {
    const { subject, text, html } = written({ kind: 'child-removed', to });
    expect(subject).toBe('Your child was removed from a household in Householdr');
    expect(text).toContain('just removed a child');
    expect(text).toContain('stay as they are');
    expect(html).not.toContain('<a ');
  });

  it.each([
    ['guardian-joined', 'Someone just accepted an invitation', 'Sign in to see who it is'],
    ['guardian-left', 'just stopped looking after', 'ask another parent or guardian to invite you'],
  ] as const)('%s: says what changed, not who it was or of whom', (kind, done, next) => {
    const { subject, text } = written({ kind, to, link });
    expect(text).toContain(done);
    expect(text).toContain(next);
    expect(text).toContain(`Your children:\n${link}`);
    expect(subject + text).not.toContain('{');
  });

  it('child-took-over: says what changed, and where to report it if it wasn’t the child', () => {
    const contact = 'https://example.org/report';
    const { text, html } = written({ kind: 'child-took-over', to }, contact);
    expect(text).toContain(
      'now has a Householdr account of their own, with their own e-mail address',
    );
    expect(text).toContain('ask a head of the household to unlink the account');
    expect(text).toContain('tell whoever runs this Householdr right away');
    expect(linksIn(html)).toContainEqual({ text: 'Report it', link: contact });
    expect(written({ kind: 'child-took-over', to }).html).not.toContain('<a ');
  });

  it('child-takes-over: says until when it can be stopped, and by whom (ADR-0043 §4)', () => {
    const day = '2026-10-15';
    const news = { kind: 'child-takes-over', to, link, day, culture: 'en-BE' } as const;
    const { subject, text } = written(news);
    expect(subject).toBe('Your child is taking over their Householdr account');
    expect(text).toContain('becomes your child’s own on 15 October 2026');
    expect(text).toContain('Ask your child whether they did this');
    expect(text).toContain(
      'choose “I don’t think my child asked for this” on the page “Your children”',
    );
    expect(text).toContain(`Your children:\n${link}`);
  });

  it('take-over-started: tells the new address when, how to stop it, and whom to write to (ADR-0043 §1, §2)', () => {
    const contact = 'https://example.org/report';
    const day = '2026-10-15';
    const taking = { kind: 'take-over-started', to, link, day, culture: 'en-BE' } as const;
    const news = { ...taking, guarded: true };
    const { subject, text, html } = written(news, contact);
    const guardians = 'Your parents or guardians get a message about it';
    expect(text).toContain(guardians);
    expect(written({ ...news, guarded: false }).text).not.toContain(guardians);
    expect(subject).toBe('Your Householdr account becomes your own on 15 October 2026');
    expect(text).toContain(`Stop it:\n${link}`);
    expect(html).toContain(`<a href="${contact}"`);
    expect(written(news).text).toContain('You can write to whoever runs this Householdr.');
  });

  it('take-over-ended: says nothing changed, whom to write to, and not who stopped it', () => {
    const contact = 'https://example.org/report';
    const { text, html } = written({ kind: 'take-over-ended', to }, contact);
    expect(text).toContain('it stays as it was');
    expect(html).toContain(`<a href="${contact}"`);
  });

  it('take-over-checking: tells the new address how it goes on, and whom to write to (ADR-0043 §3)', () => {
    const contact = 'https://example.org/report';
    const { text } = written({ kind: 'take-over-checking', to }, contact);
    expect(text).toContain('That is being checked with you first.');
    expect(text).toContain('Without an answer within 14 days it stops');
    expect(text).toContain(contact);
  });

  it('take-over-goes-ahead: says how to stop it still (ADR-0043 §2)', () => {
    const { text } = written({ kind: 'take-over-goes-ahead', to });
    expect(text).toContain('goes ahead');
    expect(text).toContain('You can stop it with the link in that first e-mail.');
  });

  it('took-over: has a link to make a way to sign in', () => {
    const { text } = written({ kind: 'took-over', to, link });
    expect(text).toContain(link);
  });

  /** Two guardians of one child, who reads English and Dutch, and the child's account. */
  const guardiansInTwoLanguages = async () => {
    const [english, dutch] = [await newAccount(), await newAccount()];
    const { db } = test.context;
    await db.$client.query(`update auth.accounts set culture = 'nl-NL' where id = $1`, [dutch.id]);
    const child = await managedTestAccount(db, { guardians: [english.id, dutch.id] });
    return { english, dutch, child };
  };
  const inTheirLanguage = () => ({
    ...context,
    flags: settableFlags({ 'choose-language': true }),
  });

  it.each([
    [
      'child-device-approved',
      'Een nieuw apparaat kan inloggen op het Householdr-account van je kind',
    ],
    ['child-passkey-added', 'Er is een passkey toegevoegd aan het Householdr-account van je kind'],
    [
      'child-passkey-removed',
      'Er is een passkey verwijderd van het Householdr-account van je kind',
    ],
    ['child-new-browser', 'Er is net ingelogd op het Householdr-account van je kind'],
    ['child-unlinked', 'Het Householdr-account van je kind is losgekoppeld van een huishouden'],
    ['child-removed', 'Je kind is verwijderd uit een huishouden in Householdr'],
    ['child-took-over', 'Je kind beheert het eigen Householdr-account nu zelf'],
    ['child-inactive', 'Het Householdr-account van je kind wordt verwijderd op'],
    ['child-takes-over', 'Je kind neemt het eigen Householdr-account over'],
    ['child-take-over-ended', 'Het Householdr-account van je kind blijft zoals het was'],
    ['child-take-over-checking', 'de wijziging wordt eerst nagekeken'],
    ['child-take-over-goes-ahead', 'de wijziging gaat door'],
    ['guardians-asked', 'Je antwoord is nodig over je kind in Householdr'],
    ['guardian-joined', 'Je kind heeft er een ouder of voogd bij in Householdr'],
    ['guardian-left', 'Iemand beheert het Householdr-account van je kind niet meer'],
  ])('%s: comes to each guardian in their own language (ADR-0014 §6)', async (kind, subject) => {
    const { db } = test.context;
    const { english, dutch, child } = await guardiansInTwoLanguages();
    // Unused for 24 months, as the warning says.
    await db.$client.query(`update auth.accounts set last_used_on = '2020-01-01' where id = $1`, [
      child,
    ]);
    if (kind === 'child-takes-over') {
      await db.$client.query(
        `insert into auth.take_overs (account_id, email, started_at)
         values ($1, 'mia@example.org', now())`,
        [child],
      );
    }
    const about = ['child-inactive', 'child-takes-over'].includes(kind) ? child : null;
    const mailTo = async (guardian: { id: string }) => {
      const { rows } = await db.$client.query<{ id: string }>(
        'insert into auth.account_emails (kind, account_id, child_id) values ($1, $2, $3) returning id',
        [kind, guardian.id, about],
      );
      await deliverAccountEmail(inTheirLanguage(), rows[0]?.id ?? '');
      const [mail] = context.mailer.sent.splice(0);
      if (!mail) throw new Error('No e-mail');
      return { ...mail, said: mail.text.split('\n').filter((line) => /^(?!https:)./.test(line)) };
    };
    const [theirs, inEnglish] = [await mailTo(dutch), await mailTo(english)];
    expect(theirs.to).toBe(dutch.email);
    expect(theirs.subject).toContain(subject);
    expect(theirs.html).toContain('<html lang="nl"');
    expect(inEnglish.html).toContain('<html lang="en"');
    // Every sentence, not only the subject.
    expect(theirs.said).toHaveLength(inEnglish.said.length);
    expect(theirs.said.filter((line) => inEnglish.said.includes(line))).toEqual([]);
    // So that a later test, of the accounts that are unused, doesn't find it.
    await db.$client.query('delete from auth.accounts where id = $1', [child]);
  });

  it('go to each guardian in their own language, in place of the child', async () => {
    const { db } = test.context;
    const { english, dutch, child } = await guardiansInTwoLanguages();
    const guardians = [
      { ...english, subject: 'Your child was removed from a household in Householdr' },
      { ...dutch, subject: 'Je kind is verwijderd uit een huishouden in Householdr' },
    ];
    const { rows } = await db.$client.query<{ id: string }>(
      `insert into auth.account_emails (kind, account_id) values ('child-removed', $1) returning id`,
      [child],
    );
    await deliverAccountEmail(inTheirLanguage(), rows[0]?.id ?? '');
    expect(context.mailer.sent).toEqual([]);
    for (const { id, email, subject } of guardians) {
      const theirs = await db.$client.query<{ id: string }>(
        'select id from auth.account_emails where account_id = $1',
        [id],
      );
      expect(theirs.rows).toHaveLength(1);
      await deliverAccountEmail(inTheirLanguage(), theirs.rows[0]?.id ?? '');
      const [mail] = context.mailer.sent.splice(0);
      expect(mail).toMatchObject({ to: email, subject });
    }
  });
});

describe('the e-mails about a new address (ADR-0010 §1, §2, ADR-0014 §2)', () => {
  const changed = {
    kind: 'email-changed',
    to: 'robin@example.org',
    account: '0b6f3a52-7c1d-4e8a-9f24-5d3c2b1a0e97',
  } as const;

  it('send the new address a link, naming no account or person (ADR-0017 §5)', () => {
    const link = 'https://householdr.example.org/change-email/a-token';
    const { subject, text, html } = written({ kind: 'email-change', to: 'sam@example.org', link });
    expect(subject).toBe('Confirm your new e-mail address for Householdr');
    expect(text).toContain(
      'Open it while you’re signed in to your Householdr account. It works once, within 30 minutes.',
    );
    expect(linksIn(html)).toContainEqual({ text: 'Use this address', link });
  });

  it('tell the previous address, without the new one and with no link (ADR-0018 §1)', () => {
    const { subject, text, html } = written(changed);
    expect(subject).toBe('The e-mail address of your Householdr account was changed');
    expect(text).toContain('This address no longer signs in to it');
    // What to do, in ADR-0028 §2's order: get in, secure the account, then change the address back.
    const steps = [
      'sign in with a passkey if you still can, or use a device that is still signed in',
      'change your password',
      'remove any passkeys you don’t recognise',
      'turn two-factor off if you didn’t turn it on',
      'sign out all other devices',
      'make new recovery codes',
      'Last, change the address back there',
    ].map((step) => text.indexOf(step));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
    // The change is one-way: without a way to sign in, the way back is a new invitation
    // (ADR-0010 §8, ADR-0028).
    expect(text).toContain('a head of your household can invite you to your profile again');
    // A head reports it to whoever runs the instance, who suspends only what they can confirm
    // (ADR-0028 §2, ADR-0018 §8).
    expect(text).toContain(
      `report it to whoever runs this Householdr, with this reference: ${changed.account}.`,
    );
    expect(text).toContain('If they can confirm it, they suspend the account.');
    expect(text).not.toContain('@');
    expect(html).not.toContain('<a ');
  });

  it('link where the instance takes reports, for a head, when it says (ADR-0028 §2)', () => {
    const contact = 'mailto:abuse@example.org?subject=<account>';
    const { text, html } = written(changed, contact);
    expect(text).toContain(`report it to whoever runs this Householdr`);
    expect(text).toContain(`Report it:\n${contact}`);
    expect(linksIn(html)).toContainEqual({ text: 'Report it', link: contact });
    expect(html).toContain('<a href="mailto:abuse@example.org?subject=&lt;account&gt;"');
  });

  it('link no contact in the other notices', () => {
    const contact = 'https://example.org/security';
    const { text } = written({ kind: 'password-changed', to: 'robin@example.org' }, contact);
    expect(text).not.toContain(contact);
    expect(text).not.toContain('whoever runs this Householdr');
  });
});

describe('the passkey e-mails (ADR-0010 §2, ADR-0014 §2)', () => {
  it('say a passkey was added or removed, and what to do if it wasn’t you, with no link', () => {
    const added = written({ kind: 'passkey-added', to: 'robin@example.org' });
    expect(added.subject).toBe('A passkey was added to your Householdr account');
    // The link comes first, and signing out other devices last.
    expect(added.text).toContain(
      'remove the passkey if it is still there, and sign out all other devices.',
    );
    expect(added.html).not.toContain('<a ');
    const removed = written({ kind: 'passkey-removed', to: 'robin@example.org' });
    expect(removed.subject).toBe('A passkey was removed from your Householdr account');
    expect(removed.text).toContain('It no longer signs in.');
    expect(removed.html).not.toContain('<a ');
  });
});

describe('the e-mails about two-factor and new devices (ADR-0010 §2, ADR-0014 §2)', () => {
  it('say what changed and what to do if it wasn’t you, with no link and no code', () => {
    const on = written({ kind: 'two-factor-on', to: 'robin@example.org' });
    expect(on.subject).toBe('Two-factor authentication was turned on for your Householdr account');
    expect(on.text).toContain('also asks for a code from your authenticator app');
    expect(on.text).toContain('turn two-factor authentication off');
    const off = written({ kind: 'two-factor-off', to: 'robin@example.org' });
    expect(off.subject).toBe(
      'Two-factor authentication was turned off for your Householdr account',
    );
    expect(off.text).toContain('Your password signs you in on its own again.');
    const codes = written({ kind: 'recovery-codes-changed', to: 'robin@example.org' });
    expect(codes.subject).toBe('New recovery codes were made for your Householdr account');
    expect(codes.text).toContain('The old ones no longer work.');
    const approved = written({ kind: 'device-approved', to: 'robin@example.org' });
    expect(approved.subject).toBe('A new device can sign in to your Householdr account');
    expect(approved.text).toContain('on a device that was signed in already');
    expect(approved.text).toContain(
      'remove any passkeys you don’t recognise, and sign out all other devices.',
    );
    const browser = written({ kind: 'new-browser', to: 'robin@example.org' });
    expect(browser.subject).toBe('New sign-in to your Householdr account');
    expect(browser.text).toContain('in a browser we don’t recognise');
    expect(browser.text).toContain('“Forgot your password?”');
    expect(browser.text).toContain(
      'remove any passkeys you don’t recognise and sign out all other devices.',
    );
    for (const mail of [on, off, codes, approved, browser]) {
      expect(mail.html).not.toContain('<a ');
      expect(mail.text).not.toMatch(/[A-Z2-9]{4}(-[A-Z2-9]{4}){3}/);
    }
  });
});

describe('delivering an account e-mail (ADR-0014 §7, clarification)', () => {
  /** The context, with a mailer whose every send fails. */
  const failing = () => ({
    ...context,
    mailer: { send: () => Promise.reject(new Error('The SMTP server is away.')) },
  });

  /** The context, with a mailer that fails its first `failures` sends, as an SMTP server can. */
  const flaky = (failures: number) => ({
    ...context,
    mailer: {
      send: (mail: Parameters<typeof context.mailer.send>[0]) =>
        failures-- > 0
          ? Promise.reject(new Error('The SMTP server is away.'))
          : context.mailer.send(mail),
    },
  });

  /** How many account e-mails wait for `accountId`. */
  const waitingRows = async (accountId: string) =>
    (
      await test.context.db.$client.query<{ n: number }>(
        'select count(*)::int as n from auth.account_emails where account_id = $1',
        [accountId],
      )
    ).rows[0]?.n;

  it('sends it with a fresh link and deletes its row', async () => {
    const account = await newAccount();
    const id = await waitingAccountEmail(test.context.db, account.id);
    await deliverAccountEmail(context, id);
    const [mail] = context.mailer.sent.splice(0);
    expect(mail?.to).toBe(account.email);
    expect(mail?.text).toMatch(/https:\/\/householdr\.example\.org\/reset-password\/[\w-]+/);
    // Delivered again, as after a retry, there is nothing left to send.
    await deliverAccountEmail(context, id);
    expect(context.mailer.sent).toEqual([]);
  });

  it.each([
    { on: false, subject: 'Choose a new password for Householdr', lang: 'en' },
    { on: true, subject: 'Kies een nieuw wachtwoord voor Householdr', lang: 'nl' },
  ])('is in the account’s language, behind its flag: $lang (ADR-0014 §6)', async (is) => {
    const account = await newAccount();
    await test.context.db.$client.query(
      `update auth.accounts set culture = 'nl-BE' where id = $1`,
      [account.id],
    );
    const id = await waitingAccountEmail(test.context.db, account.id);
    const flags = settableFlags({ 'choose-language': is.on });
    await deliverAccountEmail({ ...context, flags }, id);
    const [mail] = context.mailer.sent.splice(0);
    expect(mail?.subject).toBe(is.subject);
    expect(mail?.html).toContain(`<html lang="${is.lang}"`);
  });

  it.each([
    { on: true, language: 'nl', subject: 'Bevestig je e-mailadres voor Householdr' },
    { on: true, language: 'fr', subject: 'Confirm your e-mail address for Householdr' },
    {
      on: true,
      french: true,
      language: 'fr',
      subject: 'Confirme ton adresse e-mail pour Householdr',
    },
    { on: true, language: undefined, subject: 'Confirm your e-mail address for Householdr' },
    { on: false, language: 'nl', subject: 'Confirm your e-mail address for Householdr' },
  ])('to someone without an account is in the language they asked for it in: %o', async (is) => {
    const email = `new-${String(++next)}@example.org`;
    const queue = await workQueues({
      ...context,
      flags: settableFlags({ 'choose-language': is.on, french: is.french ?? false }),
    });
    try {
      const client = { address: '192.0.2.1', ...(is.language && { language: is.language }) };
      await requestSignUp({ ...test.context, queue }, { email }, client);
      expect(await queue.drain('account-email')).toMatchObject({ failed: 0 });
    } finally {
      await queue.stop({ graceful: false });
    }
    const mails = context.mailer.sent.splice(0).filter(({ to }) => to === email);
    expect(mails.map(({ subject }) => subject)).toEqual([is.subject]);
  });

  it('links where the instance takes reports in the notice that the address changed', async () => {
    const account = await newAccount();
    const contact = 'https://householdr.example.org/security';
    const { rows } = await test.context.db.$client.query<{ id: string }>(
      `insert into auth.account_emails (kind, account_id, email)
       values ('email-changed', $1, 'previous@example.org') returning id`,
      [account.id],
    );
    await deliverAccountEmail({ ...context, reportContact: contact }, rows[0]?.id ?? '');
    const [mail] = context.mailer.sent.splice(0);
    expect(mail?.to).toBe('previous@example.org');
    expect(mail?.text).toContain(`Report it:\n${contact}`);
    expect(mail?.text).toContain(`with this reference: ${account.id}.`);
  });

  it('keeps the row when sending fails, for the job to try again', async () => {
    const account = await newAccount();
    const id = await waitingAccountEmail(test.context.db, account.id);
    await expect(deliverAccountEmail(failing(), id)).rejects.toThrow('is away');
    await deliverAccountEmail(context, id);
    expect(context.mailer.sent.splice(0).map((mail) => mail.to)).toEqual([account.email]);
  });

  it('deletes the row when its last try fails, keeping its address no longer (ADR-0012 §5)', async () => {
    const account = await newAccount();
    const id = await waitingAccountEmail(test.context.db, account.id);
    await expect(deliverAccountEmail(failing(), id, { last: true })).rejects.toThrow('is away');
    expect(await waitingRows(account.id)).toBe(0);
  });

  it('deletes the row when preparing it fails on its last try too', async () => {
    const account = await newAccount();
    const id = await waitingAccountEmail(test.context.db, account.id);
    // A library set up without a base URL, which its type rules out and `origin` refuses.
    const baseURL = undefined as unknown as string;
    const unprepared = {
      ...context,
      auth: { ...context.auth, options: { ...context.auth.options, baseURL } },
    };
    await expect(deliverAccountEmail(unprepared, id)).rejects.toThrow('no base URL');
    expect(await waitingRows(account.id)).toBe(1);
    await expect(deliverAccountEmail(unprepared, id, { last: true })).rejects.toThrow(
      'no base URL',
    );
    expect(await waitingRows(account.id)).toBe(0);
  });

  // Draining runs the queue's jobs at once, without waiting out the worker's polls (TEST-2).

  it('gives up on a queued job after its last try, keeping only a code in the job', async () => {
    const account = await newAccount();
    const id = await waitingAccountEmail(test.context.db, account.id);
    const queue = await workQueues(refusing());
    try {
      // Its only try is its last.
      const job = await queue.send('account-email', { id }, { retryLimit: 0 });
      expect(await queue.drain('account-email')).toMatchObject({ processed: 1, failed: 1 });
      expect(await waitingRows(account.id)).toBe(0);
      // The failed job is kept for a week: only why it failed, as a code.
      const [failed] = await queue.findJobs('account-email', { id: job ?? '' });
      expect(failed?.state).toBe('failed');
      expect(failed?.output).toEqual({ name: 'JobFailed', code: 'EENVELOPE' });
    } finally {
      await queue.stop({ graceful: false });
    }
  });

  it('keeps the row through a failed try that is not its last, and sends it on the next', async () => {
    const account = await newAccount();
    const id = await waitingAccountEmail(test.context.db, account.id);
    const queue = await workQueues(flaky(1));
    try {
      // A second try, ready at once.
      await queue.send(
        'account-email',
        { id },
        { retryLimit: 1, retryDelay: 0, retryBackoff: false },
      );
      expect(await queue.drain('account-email')).toMatchObject({ processed: 2, failed: 1 });
      expect(context.mailer.sent.splice(0).map((mail) => mail.to)).toEqual([account.email]);
      expect(await waitingRows(account.id)).toBe(0);
    } finally {
      await queue.stop({ graceful: false });
    }
  });

  it('sends a sign-up’s link to the address typed', async () => {
    const email = `new-${String(++next)}@example.org`;
    const { rows } = await test.context.db.$client.query<{ id: string }>(
      "insert into auth.account_emails (kind, email) values ('sign-up', $1) returning id",
      [email],
    );
    await deliverAccountEmail(context, rows[0]?.id ?? '');
    const [mail] = context.mailer.sent.splice(0);
    expect(mail?.to).toBe(email);
    expect(mail?.text).toMatch(/https:\/\/householdr\.example\.org\/sign-up\/[\w-]+/);
  });

  it('is what the worker does with a queued job', async () => {
    const account = await newAccount();
    const queue = await workQueues(context);
    try {
      await waitingAccountEmail(test.context.db, account.id, queue);
      // Draining runs the queue's jobs at once, without waiting out the worker's polls (TEST-2).
      expect(await queue.drain('account-email')).toMatchObject({ processed: 1, failed: 0 });
      expect(context.mailer.sent.map((mail) => mail.to)).toEqual([account.email]);
    } finally {
      await queue.stop({ graceful: false });
      context.mailer.sent.splice(0);
    }
  });
});

describe('the e-mails that warn of a deletion (ADR-0012 §5)', () => {
  const about = { to: 'robin@example.org', account: 'an-account', deletionDay: '2028-11-08' };

  it('say what is deleted, on which day and how to keep the account', () => {
    const keep = 'https://householdr.example.org/sign-in';
    const email = {
      ...{ kind: 'account-inactive' as const, ...about, culture: 'en-BE', keep },
      child: false,
    };
    const { to, subject, text, html } = written(email);
    expect(to).toBe('robin@example.org');
    expect(subject).toBe('Your Householdr account will be deleted on 8 November 2028');
    expect(text).toContain('You haven’t used your Householdr account for 24 months.');
    expect(text).toContain('Then sign in before 8 November 2028.');
    expect(text).toContain(`Sign in:\n${keep}`);
    expect(text).toContain('you don’t have to do anything');
    expect(linksIn(html)).toContainEqual({ text: 'Sign in', link: keep });
    expect(text).toContain('it then shows you as “Former member”');
    // A child stays (ADR-0010 §10).
    const ofChild = written({ ...email, child: true }).text;
    expect(ofChild).toContain('your profile stays there with its history, without an account');
    expect(ofChild).not.toContain('Former member');
  });

  it('tell a guardian when a child’s account goes and how it stays, not whose it is', () => {
    const keep = 'https://householdr.example.org/children';
    const email = written({ kind: 'child-inactive', ...about, culture: 'en-BE', keep });
    expect(email.subject).toBe(
      'Your child’s Householdr account will be deleted on 8 November 2028',
    );
    expect(email.text).toContain('hasn’t been used for 24 months');
    expect(email.text).toContain('Then have the child open Householdr with it before 8 November');
    expect(email.text).toContain(`Your children:\n${keep}`);
    expect(email.text).not.toContain('an-account');
  });

  it('name the household, and say who can keep it, with the day as the account writes it', () => {
    const { subject, text } = written({
      kind: 'household-inactive',
      ...about,
      culture: 'en-US',
      household: 'a-household',
      name: 'Ash Lane',
      keep: 'https://householdr.example.org/households/a-household',
    });
    expect(subject).toBe('A household in Householdr will be deleted on November 8, 2028');
    expect(text).toContain('“Ash Lane” hasn’t been opened for 24 months.');
    expect(text).toContain('Then sign in and open “Ash Lane” before November 8, 2028.');
    expect(text).toContain('Any member with an account can do that.');
    expect(text).toContain(
      'Sign in and open the household:\nhttps://householdr.example.org/households/',
    );
  });
});

describe('warning of an inactive account and household, and deleting them (ADR-0012 §5)', () => {
  it('is what the worker does with the scheduled job, only once the e-mails were sent', async () => {
    const { db, clock } = test.context;
    const account = await newAccount();
    const setup = await testAccounts(test.url);
    const household = await setup.addHousehold(account.email, 'Ash Lane').finally(setup.close);
    const set = "set last_used_on = '2024-10-08' where id = $1";
    await db.$client.query(`update auth.accounts ${set}`, [account.id]);
    const inIt = async (statement: string) => {
      const client = await db.$client.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('householdr.household_id', $1, true)", [household]);
        const { rowCount } = await client.query(statement);
        await client.query('commit');
        return rowCount;
      } finally {
        client.release();
      }
    };
    expect(await inIt("update households set last_opened_on = '2024-10-08'")).toBe(1);
    const isThere = async () => {
      const found = await db.$client.query('select from auth.accounts where id = $1', [account.id]);
      return [found.rowCount, await inIt('select from households')];
    };
    const night = async (worker: WorkerContext) => {
      const queue = await workQueues(worker);
      try {
        await queue.send('inactivity', {});
        expect(await queue.drain('inactivity')).toMatchObject({ failed: 0 });
        await queue.drain('account-email');
      } finally {
        await queue.stop({ graceful: false });
      }
    };
    // Refused for good: nothing was sent, so nothing is deleted, however long it takes.
    await night(refusing());
    clock.advance({ hours: 31 * 24 });
    await night(context);
    expect(await isThere()).toEqual([1, 1]);
    const sent = context.mailer.sent.splice(0);
    expect(sent.map(({ to }) => to)).toEqual([account.email, account.email]);
    expect(sent.map(({ subject }) => subject).sort()).toEqual([
      'A household in Householdr will be deleted on 9 December 2026',
      'Your Householdr account will be deleted on 9 December 2026',
    ]);
    clock.advance({ hours: 31 * 24 });
    await night(context);
    expect(await isThere()).toEqual([0, 0]);
    expect(context.mailer.sent.splice(0)).toEqual([]);
  });
});

describe('deleting old account e-mails (ADR-0012 §5, clarification)', () => {
  it('is what the worker does with the scheduled job, for those older than 3 days', async () => {
    // Account e-mails written a minute either side of 3 days ago, by the test's clock: one to an
    // address and one to an account only, older, and one newer.
    const now = test.context.clock.now();
    const older = now.subtract({ hours: 72, minutes: 1 }).toString();
    const newer = now.subtract({ hours: 71, minutes: 59 }).toString();
    const account = await newAccount();
    const rows = [
      ['sign-up', null, 'older@example.org', older],
      ['password-changed', account.id, null, older],
      ['sign-up', null, 'newer@example.org', newer],
    ] as const;
    const ids: string[] = [];
    for (const row of rows) {
      const { rows: inserted } = await test.context.db.$client.query<{ id: string }>(
        'insert into auth.account_emails (kind, account_id, email, created_at) values ($1, $2, $3, $4) returning id',
        [...row],
      );
      ids.push(inserted[0]?.id ?? '');
    }
    const waiting = async () =>
      (
        await test.context.db.$client.query<{ id: string }>(
          'select id from auth.account_emails where id = any($1)',
          [ids],
        )
      ).rows.map((row) => row.id);
    const queue = await workQueues(context);
    try {
      await queue.send('expired-account-emails', {});
      expect(await queue.drain('expired-account-emails')).toMatchObject({ failed: 0 });
      expect(await waiting()).toEqual([ids[2]]);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});

describe('deleting old security records (ADR-0012 §5)', () => {
  it('is what the worker does with the scheduled job', async () => {
    const { db, clock } = test.context;
    const { id } = await newAccount();
    const newer = clock.now().subtract({ hours: 90 * 24 - 1 });
    for (const at of [newer.subtract({ hours: 1 }), newer]) {
      await db.$client.query(
        'insert into auth.security_records (account_id, occurred_at, ip_address) values ($1, $2, $3)',
        [id, at.toString(), '192.0.2.1'],
      );
    }
    const queue = await workQueues(context);
    try {
      await queue.send('expired-security-records', {});
      expect(await queue.drain('expired-security-records')).toMatchObject({ failed: 0 });
    } finally {
      await queue.stop({ graceful: false });
    }
    const { rows } = await db.$client.query<{ at: Date }>(
      'select occurred_at as at from auth.security_records where account_id = $1',
      [id],
    );
    expect(rows).toEqual([{ at: new Date(newer.epochMilliseconds) }]);
  });

  it('is, with the same job, for browsers unused, suspensions over and take-overs checked for a year', async () => {
    const { db, clock } = test.context;
    const { id } = await newAccount();
    const newer = clock.now().subtract({ hours: 365 * 24 - 1 });
    for (const [name, at] of [
      ['older', newer.subtract({ hours: 1 })],
      ['newer', newer],
    ] as const) {
      await db.$client.query(
        'insert into auth.known_browsers (account_id, browser_hash, used_at) values ($1, $2, $3)',
        [id, name, at.toString()],
      );
      await db.$client.query(
        `insert into auth.suspensions (account_id, reason, case_number, suspended_at, ended_at)
        values ($1, 'taken-over', $2, $3, $3)`,
        [id, name, at.toString()],
      );
      await db.$client.query(
        `insert into auth.take_over_checks (account_id, decision, case_number, decided_at)
        values ($1, 'yes', $2, $3)`,
        [id, name, at.toString()],
      );
    }
    const queue = await workQueues(context);
    try {
      await queue.send('expired-security-records', {});
      expect(await queue.drain('expired-security-records')).toMatchObject({ failed: 0 });
    } finally {
      await queue.stop({ graceful: false });
    }
    const { rows } = await db.$client.query(
      `select browser_hash as kept from auth.known_browsers where account_id = $1
      union all select case_number from auth.suspensions where account_id = $1
      union all select case_number from auth.take_over_checks where account_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ kept: 'newer' }, { kept: 'newer' }, { kept: 'newer' }]);
  });
});

describe('deleting old requests to sign in from another device (ADR-0012 §5)', () => {
  it('is what the worker does with the scheduled job', async () => {
    const { db, clock } = test.context;
    const newer = clock.now().subtract({ hours: 7 * 24 - 1 });
    for (const [code, at] of [
      ['older', newer.subtract({ hours: 1 })],
      ['newer', newer],
    ] as const) {
      await db.$client.query(
        'insert into auth.device_requests (device_hash, code_hash, expires_at) values ($1, $1, $2)',
        [code, at.toString()],
      );
    }
    const queue = await workQueues(context);
    try {
      await queue.send('expired-device-requests', {});
      expect(await queue.drain('expired-device-requests')).toMatchObject({ failed: 0 });
    } finally {
      await queue.stop({ graceful: false });
    }
    const { rows } = await db.$client.query('select code_hash from auth.device_requests');
    expect(rows).toEqual([{ code_hash: 'newer' }]);
  });
});

describe('deleting expired sign-up links (ADR-0012 §5, clarification)', () => {
  it('is what the worker does with the scheduled job', async () => {
    // Links that expired 8 and 6 days ago, by the test's clock.
    for (const days of [8, 6]) {
      const expiry = test.context.clock.now().subtract({ hours: days * 24 });
      await test.context.db.$client.query(
        "insert into auth.verifications (identifier, value, purpose, expires_at) values ($1, $2, 'sign-up', $3)",
        [`expired-${String(days)}`, `expired-${String(days)}@example.org`, expiry.toString()],
      );
    }
    const links = async () =>
      (
        await test.context.db.$client.query<{ value: string }>(
          "select value from auth.verifications where purpose = 'sign-up' and value like 'expired-%'",
        )
      ).rows.map((row) => row.value);
    const queue = await workQueues(context);
    try {
      await queue.send('expired-sign-up-links', {});
      expect(await queue.drain('expired-sign-up-links')).toMatchObject({ failed: 0 });
      expect(await links()).toEqual(['expired-6@example.org']);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});

describe('Download my data (ADR-0012 §6, clarification)', () => {
  /** Asks for the export of a new account, and gives the worker's queue to build it. */
  const asked = async () => {
    const account = await newAccount();
    const queue = await workQueues(context);
    const asking = { ...test.context, account: account.id, queue, recentSignIn: true };
    expect(await askDataExport(asking)).toEqual({ ok: true });
    return { ...account, queue, asking };
  };

  it('is built by the worker, which tells its account by an e-mail that links to its page', async () => {
    const { email, queue, asking } = await asked();
    try {
      expect(await queue.drain('data-export')).toMatchObject({ failed: 0 });
      expect(await queue.drain('account-email')).toMatchObject({ failed: 0 });
      expect(context.mailer.sent.at(-1)).toMatchObject({
        to: email,
        subject: 'Your Householdr data is ready to download',
        // No token, and nothing of what is in it (ADR-0014 §6).
        text: [
          'The copy of your data that you asked for is ready.',
          'Download it from your account:\nhttps://householdr.example.org/account',
          'You need to be signed in. It’s there for 24 hours, then it’s deleted.',
          'Wasn’t it you? Then someone else is signed in to your account. On the security page, change your password if you have one, remove any passkeys you don’t recognise, turn two-factor off if you didn’t turn it on, and sign out all other devices.',
        ].join('\n\n'),
      });
      expect(await dataExportOf(asking)).toEqual({ ok: true, state: 'ready', confirm: false });
    } finally {
      await queue.stop({ graceful: false });
    }
  });

  it('is deleted by the scheduled job once its 24 hours are over (ADR-0012 §5)', async () => {
    const { id, queue } = await asked();
    const kept = async () =>
      (
        await test.context.db.$client.query(
          'select id from auth.data_exports where account_id = $1',
          [id],
        )
      ).rowCount;
    try {
      await queue.drain('data-export');
      await queue.send('expired-data-exports', {});
      await queue.drain('expired-data-exports');
      expect(await kept()).toBe(1);
      test.context.clock.advance({ hours: 24 });
      await queue.send('expired-data-exports', {});
      expect(await queue.drain('expired-data-exports')).toMatchObject({ failed: 0 });
      expect(await kept()).toBe(0);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});

describe('the recovered-with-code e-mail (ADR-0030 §2, ADR-0014 §2)', () => {
  it('says a recovery code was used, and how to undo it within 7 days, with no link', () => {
    const { to, subject, text, html } = written({
      kind: 'recovered-with-code',
      to: 'robin@example.org',
    });
    expect(to).toBe('robin@example.org');
    expect(subject).toBe('Someone got back into your Householdr account with a recovery code');
    expect(text).toContain('one of your recovery codes to set a new password or passkey');
    expect(text).toContain('Every device was signed out.');
    expect(text).toContain('Within 7 days, use “Forgot your password?” on the sign-in page');
    expect(html).not.toContain('<a ');
  });
});

describe('the passkey-recovered e-mail (ADR-0010 §8, ADR-0014 §2)', () => {
  it('says every device was signed out, and what to do if it wasn’t you, with no link', () => {
    const { subject, text, html } = written({ kind: 'passkey-recovered', to: 'robin@example.org' });
    expect(subject).toBe('A new passkey was added to your Householdr account');
    expect(text).toContain('every device was signed out');
    expect(text).toContain('If you lost a device, remove its passkey on the security page.');
    expect(text).toContain('Secure your e-mail account first. Then sign in, or use “Forgot your');
    expect(text).toContain(
      'remove the passkeys you don’t recognise, choose a new password, sign out all other devices and make new recovery codes.',
    );
    expect(html).not.toContain('<a ');
  });
});

describe('the account-unlinked e-mail (ADR-0010 §5, ADR-0030 §3)', () => {
  it('says what ended and what stays, without naming the household', () => {
    const { subject, text, html } = written({ kind: 'account-unlinked', to: 'sam@example.org' });
    expect(subject).toBe('Your Householdr account was unlinked from a household');
    expect(text).toContain('You no longer see that household. Your account, your other households');
    expect(text).toContain('Ask a head of that household. They can invite you again.');
    expect(text).toContain('whoever runs this Householdr can give you your data from it.');
    expect(html).not.toContain('<a ');
  });

  it('links where to ask for their data, if the instance has a contact', () => {
    const contact = 'mailto:abuse@example.org';
    const { text } = written({ kind: 'account-unlinked', to: 'sam@example.org' }, contact);
    expect(text).toContain(`Ask for your data:\n${contact}`);
  });
});

describe('the e-mail that an access key was made (ADR-0025 §2, ADR-0014 §2)', () => {
  it('leads to ending it, without the key', () => {
    const link = 'https://householdr.example.org/security';
    const mail = written({ kind: 'access-key-made', to: 'robin@example.org', link });
    expect(mail.subject).toBe('An access key was made in your Householdr account');
    expect(mail.text).toBe(
      [
        'An access key was just made in your Householdr account. A tool that has it can read your tasks of this week and the next. If the key allows it, the tool can also mark them as done.',
        'Wasn’t it you? Then choose “End this key” on the security page. From then on, nobody can use it.',
        `Go to the security page:\n${link}`,
        'Someone else may be signed in to your account too. On the same page, change your password if you have one, remove any passkeys you don’t recognise, and sign out all other devices.',
      ].join('\n\n'),
    );
  });
});

describe('the e-mail that an assistant was connected (ADR-0053 §1, ADR-0014 §2)', () => {
  it('leads to ending the connection', () => {
    const link = 'https://householdr.example.org/security';
    const mail = written({ kind: 'assistant-connected', to: 'robin@example.org', link });
    expect(mail.subject).toBe('An AI assistant was connected to your Householdr account');
    expect(mail.text).toBe(
      [
        'An AI assistant was just connected to your Householdr account. It can read your tasks of this week and the next. If that was allowed, it can also mark them as done.',
        'Wasn’t it you? Then end the connection on the security page. From then on, the assistant can’t read your tasks any more.',
        `Go to the security page:\n${link}`,
        'Someone else may be signed in to your account too. On the same page, change your password if you have one, remove any passkeys you don’t recognise, and sign out all other devices.',
      ].join('\n\n'),
    );
  });
});

describe('the e-mail that a calendar address was made (ADR-0041 §2, ADR-0014 §2)', () => {
  it('leads to ending it, whichever devices are signed in, without the address', () => {
    const link = 'https://householdr.example.org/account/calendar';
    const mail = written({ kind: 'calendar-address-made', to: 'robin@example.org', link });
    expect(mail.subject).toBe('An address was made for your Householdr calendar');
    expect(mail.text).toBe(
      [
        'A private address for a calendar was just made in your Householdr account. Whoever has it can read your tasks of this week and the next.',
        'Wasn’t it you? Then choose “End the address” on the page “Your calendar” in your account. From then on, nobody can read your tasks with it.',
        `Go to your calendar:\n${link}`,
        'Someone else may be signed in to your account too. On the security page, change your password if you have one, remove any passkeys you don’t recognise, and sign out all other devices.',
      ].join('\n\n'),
    );
  });
});
