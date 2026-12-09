import type { Config } from "../../config/env.ts";
import type { Audit } from "../../middleware/request.ts";
import type { Purpose } from "../../modules/auth/auth.repository.ts";
import type { MailTransport } from "./smtp.ts";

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

  private outcome(
    purpose: Purpose,
    result: "accepted" | "failed" | "capacity",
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
