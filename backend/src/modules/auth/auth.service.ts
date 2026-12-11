import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "../../config/env.ts";
import type { Delivery } from "../../integrations/mail/delivery.ts";
import {
  HttpError,
  invalidToken,
  unauthenticated,
  unavailable,
} from "../../middleware/errors.ts";
import type { Audit } from "../../middleware/request.ts";
import { opaqueSecret, tokenDigest } from "./auth.crypto.ts";
import type { PasswordWork } from "./auth.crypto.ts";
import type {
  AuthRepository,
  AuthTransaction,
  Purpose,
} from "./auth.repository.ts";
import type { Session, Sessions } from "./session.service.ts";

export const receipts = {
  verification:
    "If this email can receive a verification link, we’ll send one.",
  reset: "If this email can receive a password reset link, we’ll send one.",
  verified: "Email verified. Sign in to continue.",
  resetDone: "Password reset. Sign in with your new password.",
  logout: "You have signed out.",
  changed: "Your password has been changed.",
};

const invalidCredentials = () =>
  new HttpError(
    401,
    "INVALID_CREDENTIALS",
    "The email or password is incorrect.",
  );

export class AuthService {
  private readonly repository: AuthRepository;
  private readonly sessions: Sessions;
  private readonly password: PasswordWork;
  private readonly dummyHash: string;
  private readonly delivery: Delivery;
  private readonly config: Config;
  private readonly log: Audit;
  private readonly sessionChanged:
    ((scope: { sessionId?: string; userId?: string }) => void) | undefined;

  constructor(
    repository: AuthRepository,
    sessions: Sessions,
    password: PasswordWork,
    dummyHash: string,
    delivery: Delivery,
    config: Config,
    log: Audit,
    sessionChanged?: (scope: { sessionId?: string; userId?: string }) => void,
  ) {
    this.repository = repository;
    this.sessions = sessions;
    this.password = password;
    this.dummyHash = dummyHash;
    this.delivery = delivery;
    this.config = config;
    this.log = log;
    this.sessionChanged = sessionChanged;
  }

  private async mailReceipt(purpose: Purpose, work: () => Promise<void>) {
    const start = performance.now();
    await work();
    const remaining =
      this.config.MAIL_PUBLIC_MIN_MS - (performance.now() - start);
    if (remaining > 0) await delay(Math.ceil(remaining));
    return { message: receipts[purpose] };
  }

  private async issue(tx: AuthTransaction, purpose: Purpose, userId: string) {
    const secret = opaqueSecret();
    const hash = tokenDigest(secret);
    const ttl =
      purpose === "verification"
        ? this.config.VERIFICATION_TTL_SECONDS
        : this.config.RESET_TTL_SECONDS;
    await tx.issueToken(randomUUID(), userId, hash, purpose, ttl);
    return { secret, hash };
  }

  async register(data: {
    email: string;
    password: string;
    display_name: string;
  }) {
    return this.mailReceipt("verification", async () => {
      const hash = await this.password.hash(data.password);
      const userId = randomUUID();
      const issued = await this.repository.atomic(async (tx) => {
        const created = await tx.createUser({
          id: userId,
          email: data.email,
          hash,
          displayName: data.display_name,
        });
        return created ? this.issue(tx, "verification", userId) : undefined;
      });
      if (issued) this.deliver("verification", data.email, issued);
    });
  }

  private deliver(
    purpose: Purpose,
    email: string,
    issued: { secret: string; hash: Buffer },
  ) {
    this.delivery.schedule(purpose, email, issued.secret, async () =>
      Boolean(await this.repository.tokenOwner(issued.hash, purpose)),
    );
  }

  async requestEmail(purpose: Purpose, email: string) {
    return this.mailReceipt(purpose, async () => {
      const account = await this.repository.userByEmail(email);
      if (!account) return;
      const issued = await this.repository.atomic(async (tx) => {
        const user = await tx.lockUser(account.id);
        if (!user || Boolean(user.verified_at) !== (purpose === "reset"))
          return undefined;
        const allowed = await tx.canIssue(
          user.id,
          purpose,
          this.config.MAIL_ISSUE_COOLDOWN_SECONDS,
          this.config.MAIL_ISSUE_WINDOW_SECONDS,
          this.config.MAIL_ISSUE_QUOTA,
        );
        if (!allowed) return undefined;
        await tx.revokeTokens(user.id, purpose);
        return this.issue(tx, purpose, user.id);
      });
      if (issued) this.deliver(purpose, email, issued);
    });
  }

  async verify(token: string) {
    const hash = tokenDigest(token);
    await this.repository.atomic(async (tx) => {
      const id = await tx.tokenOwner(hash, "verification");
      const user = id ? await tx.lockUser(id) : undefined;
      if (
        !user ||
        user.verified_at ||
        !(await tx.claimToken(hash, "verification", user.id))
      )
        throw invalidToken();
      await tx.verifyUser(user.id);
    });
    this.log("email_verified");
    return { message: receipts.verified };
  }

  async login(email: string, password: string, previous: Session) {
    const snapshot = await this.repository.userByEmail(email);
    const verifiedProof = await this.password.verify(
      snapshot?.password_hash ?? this.dummyHash,
      password,
    );
    if (!snapshot || !verifiedProof) throw invalidCredentials();
    const result = await this.repository.atomic(async (tx) => {
      const user = await tx.lockUser(snapshot.id);
      if (!user || user.password_hash !== snapshot.password_hash)
        throw invalidCredentials();
      if (!user.verified_at)
        throw new HttpError(
          403,
          "EMAIL_VERIFICATION_REQUIRED",
          "Verify your email before signing in.",
        );
      const live = await this.sessions.find(previous.id, tx);
      if (!live || !(await this.sessions.revoke(live, tx)))
        throw unauthenticated();
      const session = await this.sessions.issue(tx, user.id);
      const data = await this.current(session, tx);
      return { session, data };
    });
    this.sessionChanged?.({ sessionId: previous.id });
    return result;
  }

  async current(session: Session, store: AuthTransaction = this.repository) {
    const actor = session.principal;
    if (!actor?.verified) throw unauthenticated();
    const account = await store.account(actor.userId);
    if (!account) throw unavailable();
    if (!account.email_verified) throw unauthenticated();
    return {
      id: account.id,
      email: account.email,
      display_name: account.display_name,
      email_verified: true,
      session: {
        authenticated_at: new Date(actor.state.authenticated_at).toISOString(),
        idle_expires_at: session.expires.toISOString(),
        absolute_expires_at: new Date(
          actor.state.absolute_expires_at,
        ).toISOString(),
      },
    };
  }

  async logout(session: Session) {
    if (!session.principal || !(await this.sessions.revoke(session)))
      throw unauthenticated();
    this.log("session_revoked", { reason: "logout" });
    this.sessionChanged?.({ sessionId: session.id });
    return { message: receipts.logout };
  }

  async reset(token: string, newPassword: string) {
    const hash = tokenDigest(token);
    if (!(await this.repository.tokenOwner(hash, "reset")))
      throw invalidToken();
    const newHash = await this.password.hash(newPassword);
    const userId = await this.repository.atomic(async (tx) => {
      const id = await tx.tokenOwner(hash, "reset");
      const user = id ? await tx.lockUser(id) : undefined;
      if (!user?.verified_at || !(await tx.claimToken(hash, "reset", user.id)))
        throw invalidToken();
      await this.replaceCredential(tx, user.id, newHash);
      return user.id;
    });
    this.log("sessions_revoked", { reason: "reset" });
    this.sessionChanged?.({ userId });
    return { userId, data: { message: receipts.resetDone } };
  }

  async change(session: Session, current: string, next: string) {
    const actor = session.principal;
    if (!actor?.verified) throw unauthenticated();
    const snapshot = await this.repository.userById(actor.userId);
    if (!snapshot?.verified_at) throw unauthenticated();
    if (!(await this.password.verify(snapshot.password_hash, current))) {
      throw new HttpError(
        403,
        "CURRENT_PASSWORD_INVALID",
        "The current password is incorrect.",
      );
    }
    const newHash = await this.password.hash(next);
    await this.repository.atomic(async (tx) => {
      const user = await tx.lockUser(actor.userId);
      if (!user?.verified_at) throw unauthenticated();
      if (user.password_hash !== snapshot.password_hash) {
        throw new HttpError(
          409,
          "CREDENTIALS_CHANGED",
          "Your credentials changed. Sign in and try again.",
        );
      }
      const live = await this.sessions.find(session.id, tx);
      if (!live?.principal?.verified) throw unauthenticated();
      await this.replaceCredential(tx, actor.userId, newHash);
    });

    this.log("sessions_revoked", { reason: "password_change" });
    this.sessionChanged?.({ userId: actor.userId });
    try {
      const replacement = await this.repository.atomic(async (tx) => {
        const user = await tx.lockUser(actor.userId);
        // A reset or a newer credential write between transactions wins.
        if (!user?.verified_at || user.password_hash !== newHash)
          return undefined;
        return this.sessions.issue(tx, actor.userId, actor.state);
      });
      if (replacement)
        return {
          session: replacement,
          data: { message: receipts.changed, reauthentication_required: false },
        };
    } catch {
      this.log("session_replacement_failed");
    }
    return {
      data: { message: receipts.changed, reauthentication_required: true },
    };
  }

  private async replaceCredential(
    store: AuthTransaction,
    userId: string,
    hash: string,
  ) {
    await store.changeHash(userId, hash);
    await store.revokeTokens(userId, "reset");
    await store.revokeSessions(userId);
  }
}
