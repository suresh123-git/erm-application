import { Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { AppConfig } from '../common/config.js';

export interface MailMessage { to: string; subject: string; text: string; html: string }
/** Outbound email port. */
export interface Mailer {
  send(m: MailMessage): Promise<void>;
}
export const MAILER = Symbol('MAILER');

/** Development: logs a masked recipient and the subject only. */
export class LogMailer implements Mailer {
  private readonly log = new Logger('Mailer');
  async send(m: MailMessage): Promise<void> {
    this.log.log({ msg: 'email (log transport, not sent)', to: m.to.replace(/(.).+@/, '$1***@'), subject: m.subject });
  }
}

/** Tests: keeps messages in memory. Refused in production by config. */
export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  failNext = 0;
  async send(m: MailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('simulated SMTP failure');
    }
    this.sent.push(m);
  }
}

/** SMTP with TLS where the server offers it; one pooled transport per process. */
export class SmtpMailer implements Mailer {
  private readonly transport: ReturnType<typeof nodemailer.createTransport>;
  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport(url, { pool: true, maxConnections: 3 } as never);
  }
  async send(m: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
  }
}

export function mailerFactory(c: AppConfig): Mailer {
  if (c.MAIL_TRANSPORT === 'smtp') return new SmtpMailer(c.SMTP_URL!, c.MAIL_FROM);
  if (c.MAIL_TRANSPORT === 'memory') return new MemoryMailer();
  return new LogMailer();
}
