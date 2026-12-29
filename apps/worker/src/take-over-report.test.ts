import { recordingMailer } from '@householdr/application/testing';
import { expect, it } from 'vitest';
import { mailOperator } from './take-over-report';

const account = '7f0a7f34-6a5c-4a53-9a43-0d6b1f3c8b52';

it('tells the operator what to check by e-mail, with nothing but the id (ADR-0043 §3)', async () => {
  const mailer = recordingMailer();
  await mailOperator(
    { mailer, reportContact: 'mailto:abuse%2Bus@example.org?subject=Hi' },
    account,
  );
  expect(mailer.sent).toHaveLength(1);
  expect(mailer.sent[0]).toMatchObject({
    to: 'abuse+us@example.org',
    subject: `To check with a child: Householdr account ${account}`,
    text: expect.stringContaining('within 14 days of the report') as string,
  });
});

it.each([null, undefined, 'https://example.org/report'])(
  'sends nothing when the contact is %s, as that takes no e-mail',
  async (reportContact) => {
    const mailer = recordingMailer();
    await mailOperator({ mailer, reportContact }, account);
    expect(mailer.sent).toEqual([]);
  },
);
