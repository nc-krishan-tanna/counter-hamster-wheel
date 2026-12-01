/** The `Mailer` interface (U2) and the provider refusal it reports. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: EmailMessage, signal: AbortSignal): Promise<void>;
}

/** A provider's refusal, with its HTTP status. */
export class MailerError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`mail provider answered ${status}`);
    this.status = status;
  }
}
