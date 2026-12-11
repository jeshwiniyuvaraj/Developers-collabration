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
  | { kind: "loading" | "guest" }
  | { kind: "error"; retryable: boolean }
  | { kind: "user"; user: CurrentUser };
type SessionContext = {
  status: Status;
  signedIn(user: CurrentUser): void;
  signedOut(): void;
  refresh(): void;
  securityChanged(): void;
};
const Context = createContext<SessionContext | null>(null);
const restoreDelays = [400, 1200, 3000];

function canRetryRestore(error: unknown) {
  if (error instanceof ApiError)
    return ["SERVICE_UNAVAILABLE", "HTTP_ERROR", "INTERNAL_ERROR"].includes(
      error.code,
    );
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "TimeoutError")
  );
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const active = useRef<AbortController | null>(null);
  const restoreTimer = useRef<number | undefined>(undefined);
  const channel = useRef<BroadcastChannel | null>(null);

  const cancelRestore = useCallback(() => {
    active.current?.abort();
    window.clearTimeout(restoreTimer.current);
  }, []);

  const signedIn = useCallback(
    (user: CurrentUser) => {
      cancelRestore();
      setStatus({ kind: "user", user });
      channel.current?.postMessage("auth-changed");
    },
    [cancelRestore],
  );

  const signedOut = useCallback(() => {
    cancelRestore();
    forgetSession();
    setStatus({ kind: "guest" });
    channel.current?.postMessage("auth-changed");
  }, [cancelRestore]);

  const refresh = useCallback(() => {
    cancelRestore();
    const controller = new AbortController();
    active.current = controller;
    function restore(attempt: number) {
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
          else {
            const retryable = canRetryRestore(error);
            const delay = restoreDelays[attempt];
            if (
              retryable &&
              delay !== undefined &&
              document.visibilityState === "visible"
            ) {
              restoreTimer.current = window.setTimeout(
                () => restore(attempt + 1),
                delay,
              );
              return;
            }
            setStatus((previous) =>
              previous.kind === "user" &&
              Date.parse(previous.user.session.idle_expires_at) > Date.now()
                ? previous
                : { kind: "error", retryable },
            );
          }
        });
    }
    restore(0);
  }, [cancelRestore]);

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
      cancelRestore();
      channel.current?.close();
      channel.current = null;
      release();
    };
  }, [cancelRestore, refresh, signedOut]);

  const waitingForApi = status.kind === "error" && status.retryable;
  useEffect(() => {
    if (!waitingForApi) return;
    function retryWhenVisible() {
      if (document.visibilityState === "visible") refresh();
    }
    const timer = window.setInterval(retryWhenVisible, 15000);
    window.addEventListener("online", retryWhenVisible);
    document.addEventListener("visibilitychange", retryWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", retryWhenVisible);
      document.removeEventListener("visibilitychange", retryWhenVisible);
    };
  }, [refresh, waitingForApi]);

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
