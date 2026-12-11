import type { Config } from "../../config/env.ts";
import type { Audit } from "../../middleware/request.ts";
import type { Purpose } from "../../modules/auth/auth.repository.ts";
import type { DeliveryStatus, MailTransport } from "./smtp.ts";

export class Delivery {
  private readonly active = new Set<Promise<void>>();
  private failures = 0;
  private closing = false;

  private readonly config: Config;
  private readonly transport: MailTransport;
  private readonly log: Audit;

  constructor(config: Config, transport: MailTransport, log: Audit) {
    this.config = config;
    this.transport = transport;
    this.log = log;
  }

  schedule(
    purpose: Purpose,
    recipient: string,
    token: string,
    isCurrent: () => Promise<boolean>,
  ) {
    if (this.closing || this.active.size >= this.config.SMTP_CONCURRENCY) {
      this.outcome(purpose, "capacity");
      return;
    }
    const operation = new Promise<void>((resolve) => setImmediate(resolve))
      .then(async () => {
        if (!(await isCurrent())) {
          this.log("mail_delivery", { purpose, result: "superseded" });
          return;
        }
        const verification = purpose === "verification";
        const link = new URL(
          verification ? "/auth/verify" : "/auth/reset",
          this.config.PUBLIC_ORIGIN,
        );
        link.hash = new URLSearchParams({ token }).toString();
        const subject = verification
          ? "Verify your CodeSync email"
          : "Reset your CodeSync password";
        const accepted = await this.transport.send({
          to: recipient,
          subject,
          text: `${subject}\n\nOpen this one-time link:\n${link.href}\n\nYou can ignore this message if you didn't request it.\n`,
        });
        this.outcome(purpose, accepted ? "accepted" : "failed");
      })
      .catch(() => this.outcome(purpose, "failed"))
      .finally(() => {
        this.active.delete(operation);
      });
    this.active.add(operation);
  }

  async invitation(
    id: string,
    recipient: string,
    token: string,
    isCurrent: () => Promise<boolean>,
  ): Promise<DeliveryStatus> {
    if (this.closing || this.active.size >= this.config.SMTP_CONCURRENCY) {
      this.outcome("invitation", "capacity");
      return "failed";
    }
    const result = Promise.resolve()
      .then(async (): Promise<DeliveryStatus> => {
        if (!(await isCurrent())) return "failed";
        const link = new URL(`/invitations/${id}`, this.config.PUBLIC_ORIGIN);
        link.hash = new URLSearchParams({ token }).toString();
        return this.transport.submit({
          to: recipient,
          subject: "CodeSync workspace invitation",
          text: `You have been invited to a CodeSync workspace. Sign in with the invited email to respond:\n${link.href}\n`,
        });
      })
      .catch((): DeliveryStatus => "unconfirmed");
    const operation = result
      .then((status) => {
        this.outcome(
          "invitation",
          status === "submitted" ? "accepted" : status,
        );
      })
      .finally(() => this.active.delete(operation));
    this.active.add(operation);
    return result;
  }

  private outcome(
    purpose: Purpose | "invitation",
    result: "accepted" | "failed" | "capacity" | "unconfirmed",
  ) {
    this.log("mail_delivery", { purpose, result });
    this.failures = result === "accepted" ? 0 : this.failures + 1;
    if (this.failures === 3)
      this.log("mail_delivery_alert", { consecutive_failures: this.failures });
  }

  async close() {
    this.closing = true;
    await Promise.all(this.active);
    this.transport.close();
  }
}
