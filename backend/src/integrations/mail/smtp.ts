import nodemailer from "nodemailer";
import type { Config } from "../../config/env.ts";

export type Mail = { to: string; subject: string; text: string };
export type MailTransport = {
  send(mail: Mail): Promise<boolean>;
  close(): void;
};

export function smtpTransport(config: Config): MailTransport {
  const max = config.SMTP_TIMEOUT_MS;
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_MODE === "tls",
    requireTLS: config.SMTP_MODE === "starttls",
    ignoreTLS: config.SMTP_MODE === "local",
    connectionTimeout: max,
    greetingTimeout: max,
    socketTimeout: max,
    dnsTimeout: max,
    auth: config.SMTP_USER
      ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD }
      : undefined,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    async send(mail) {
      try {
        const info = await transport.sendMail({
          from: config.SMTP_FROM,
          ...mail,
          signal: AbortSignal.timeout(max),
        });
        return info.accepted.length === 1;
      } catch {
        return false;
      }
    },
    close() {
      transport.close();
    },
  };
}
