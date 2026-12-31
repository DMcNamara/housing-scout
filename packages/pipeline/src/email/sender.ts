import nodemailer, { type Transporter } from 'nodemailer';
import { Resend } from 'resend';

export interface EmailMessage {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  headers?: Record<string, string>;
  /** Provider-side dedup key: a retry with the same key is never delivered twice (Resend, 24h). */
  idempotencyKey?: string;
}

export interface EmailSendResult {
  messageId?: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

const DEFAULT_FROM = 'Housing Scout <noreply@housingscout.local>';

function resolveDefaultFrom(): string {
  // `||` (not `??`) so a blank `EMAIL_FROM=` line still falls through.
  return process.env.EMAIL_FROM?.trim() || DEFAULT_FROM;
}

export interface SmtpMailpitOptions {
  host?: string;
  port?: number;
  defaultFrom?: string;
}

/**
 * Local / self-hosted SMTP email sender compatible with Mailpit (`localhost:1025`).
 */
export class SmtpMailpitEmailSender implements EmailSender {
  private readonly transporter: Transporter;
  private readonly defaultFrom: string;

  constructor(options: SmtpMailpitOptions = {}) {
    const host = options.host ?? process.env.SMTP_HOST ?? 'localhost';
    const port = options.port ?? Number(process.env.SMTP_PORT ?? 1025);
    this.defaultFrom = options.defaultFrom ?? resolveDefaultFrom();
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: false,
    });
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const info = await this.transporter.sendMail({
      from: message.from ?? this.defaultFrom,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      headers: message.headers,
    });
    return { messageId: info.messageId };
  }
}

export interface ResendEmailSenderOptions {
  apiKey: string;
  defaultFrom?: string;
}

/**
 * Cloud outbound-only transactional email sender backed by Resend.
 */
export class ResendEmailSender implements EmailSender {
  private readonly client: Resend;
  private readonly defaultFrom: string;

  constructor(options: ResendEmailSenderOptions) {
    this.client = new Resend(options.apiKey);
    this.defaultFrom = options.defaultFrom ?? resolveDefaultFrom();
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const result = await this.client.emails.send(
      {
        from: message.from ?? this.defaultFrom,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      },
      message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : undefined,
    );
    if (result.error) {
      // The key was already used with a different body (retries re-sign links), so an earlier
      // attempt was accepted and this recipient already has the email.
      if (message.idempotencyKey && result.error.name === 'invalid_idempotent_request') {
        return {};
      }
      throw new Error(`Resend send failed: ${result.error.message}`);
    }
    return { messageId: result.data?.id };
  }
}

export function createEmailSender(): EmailSender {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (apiKey && process.env.NODE_ENV === 'production') {
    return new ResendEmailSender({ apiKey });
  }
  return new SmtpMailpitEmailSender();
}
