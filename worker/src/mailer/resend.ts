/** The hosted service and self-hosters: Resend through its official SDK (NFR Requirements Q2). */
import { Resend } from 'resend';
import { MailerError, type Mailer } from './types.ts';

export interface ResendLike {
  emails: {
    send(input: {
      from: string;
      to: string;
      subject: string;
      text: string;
    }): Promise<{ data: unknown; error: { statusCode?: number | null } | null }>;
  };
}

export function resendMailer(config: { client: ResendLike; from: string }): Mailer {
  return {
    async send(m, signal) {
      const result = await Promise.race([
        config.client.emails.send({
          from: config.from,
          to: m.to,
          subject: m.subject,
          text: m.text,
        }),
        new Promise<never>((_r, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
      ]);
      if (result.error) throw new MailerError(result.error.statusCode ?? 500);
    },
  };
}

export const resendClient = (apiKey: string): ResendLike =>
  new Resend(apiKey) as unknown as ResendLike;
