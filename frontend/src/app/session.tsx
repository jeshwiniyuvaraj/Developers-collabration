import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { currentUser } from "../features/auth/auth-api";
import type { CurrentUser } from "../features/auth/auth-api";
import {
  ApiError,
  forgetSession,
  isAbort,
  onSessionExpired,
} from "../services/api";

type Status =
  { kind: "loading" | "guest" | "error" } | { kind: "user"; user: CurrentUser };
type SessionContext = {
  status: Status;
  signedIn(user: CurrentUser): void;
  signedOut(): void;
  refresh(): void;
  securityChanged(): void;
};
const Context = createContext<SessionContext | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const active = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const signedIn = useCallback((user: CurrentUser) => {
    active.current?.abort();
    setStatus({ kind: "user", user });
    channel.current?.postMessage("auth-changed");
  }, []);

  const signedOut = useCallback(() => {
    active.current?.abort();
    forgetSession();
    setStatus({ kind: "guest" });
    channel.current?.postMessage("auth-changed");
  }, []);

  const refresh = useCallback(() => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    void currentUser(controller.signal)
      .then((user) => {
        if (!controller.signal.aborted) setStatus({ kind: "user", user });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        if (
          error instanceof ApiError &&
          error.code === "AUTHENTICATION_REQUIRED"
        )
          setStatus({ kind: "guest" });
        else
          setStatus((previous) =>
            previous.kind === "user" &&
            Date.parse(previous.user.session.idle_expires_at) > Date.now()
              ? previous
              : { kind: "error" },
          );
      });
  }, []);

  const securityChanged = useCallback(() => {
    channel.current?.postMessage("auth-changed");
    refresh();
  }, [refresh]);

  useEffect(() => {
    const release = onSessionExpired(signedOut);
    if ("BroadcastChannel" in window) {
      const updates = new BroadcastChannel("codesync-auth");
      channel.current = updates;
      updates.onmessage = (event) => {
        if (event.data !== "auth-changed") return;
        forgetSession();
        setStatus((previous) =>
          previous.kind === "user" ? { kind: "loading" } : previous,
        );
        refresh();
      };
    }
    refresh();
    return () => {
      active.current?.abort();
      channel.current?.close();
      channel.current = null;
      release();
    };
  }, [refresh, signedOut]);

  const expires =
    status.kind === "user" ? status.user.session.idle_expires_at : undefined;
  useEffect(() => {
    if (!expires) return;
    // Re-check against the server so a qualifying write in another tab can extend the session.
    const remaining = Date.parse(expires) - Date.now();
    const timer = window.setTimeout(
      () => {
        if (remaining <= 0) signedOut();
        else refresh();
      },
      Math.max(0, remaining) + 100,
    );
    const checkVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const poll = window.setInterval(checkVisible, 60000);
    document.addEventListener("visibilitychange", checkVisible);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", checkVisible);
    };
  }, [expires, refresh, signedOut]);

  return (
    <Context.Provider
      value={{ status, signedIn, signedOut, refresh, securityChanged }}
    >
      {children}
    </Context.Provider>
  );
}

export function useSession() {
  const session = useContext(Context);
  if (!session) throw new Error("SessionProvider is required.");
  return session;
}
