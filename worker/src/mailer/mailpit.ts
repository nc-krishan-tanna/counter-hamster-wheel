/** Local development and CI only: Mailpit's HTTP send API, so no real email leaves the machine. */
import { MailerError, type Mailer } from './types.ts';

export function mailpitMailer(config: { url: string; from: string }): Mailer {
  return {
    async send(m, signal) {
      const res = await fetch(`${config.url}/api/v1/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          From: { Email: config.from },
          To: [{ Email: m.to }],
          Subject: m.subject,
          Text: m.text,
        }),
        signal,
      });
      if (!res.ok) throw new MailerError(res.status);
    },
  };
}
