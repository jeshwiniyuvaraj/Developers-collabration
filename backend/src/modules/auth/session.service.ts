import type { Config } from "../../config/env.ts";
import { unavailable } from "../../middleware/errors.ts";
import { csrfToken, opaqueSecret, sessionKey } from "./auth.crypto.ts";
import type {
  AuthRepository,
  AuthTransaction,
  SessionRow,
  SessionState,
} from "./auth.repository.ts";

export type Session = {
  id: string;
  csrf: string;
  expires: Date;
  principal: Principal | null;
};
export type Principal = {
  userId: string;
  verified: boolean;
  state: SessionState;
};

export class Sessions {
  private readonly storage: AuthRepository;
  private readonly config: Config;

  constructor(storage: AuthRepository, config: Config) {
    this.storage = storage;
    this.config = config;
  }

  private materialize(id: string, row: SessionRow): Session {
    const principal =
      row.user_id && row.sess.authenticated_at && row.sess.absolute_expires_at
        ? {
            userId: row.user_id,
            verified: row.verified === true,
            state: {
              authenticated_at: row.sess.authenticated_at,
              absolute_expires_at: row.sess.absolute_expires_at,
            },
          }
        : null;
    return {
      id,
      principal,
      expires: row.expire,
      csrf: csrfToken(id, this.config.SESSION_SECRET),
    };
  }

  async find(id: string, store: AuthTransaction = this.storage) {
    const row = await store.session(sessionKey(id));
    return row ? this.materialize(id, row) : undefined;
  }

  async anonymous() {
    const id = opaqueSecret();
    await this.storage.createAnonymous(
      sessionKey(id),
      this.config.ANONYMOUS_SESSION_SECONDS,
    );
    const session = await this.find(id);
    if (!session) throw unavailable();
    return session;
  }

  async issue(store: AuthTransaction, userId: string, previous?: SessionState) {
    const id = opaqueSecret();
    const issued = await store.createSession(
      sessionKey(id),
      userId,
      this.config.SESSION_IDLE_SECONDS,
      this.config.SESSION_ABSOLUTE_SECONDS,
      previous,
    );
    if (!issued) throw unavailable();
    return this.materialize(id, { ...issued, user_id: userId, verified: true });
  }

  async touch(session: Session) {
    if (session.principal) {
      await this.storage.touch(
        sessionKey(session.id),
        session.principal.userId,
        this.config.SESSION_IDLE_SECONDS,
        this.config.SESSION_TOUCH_SECONDS,
      );
    }
  }

  revoke(session: Session, store: AuthTransaction = this.storage) {
    return store.deleteSession(sessionKey(session.id));
  }
}
