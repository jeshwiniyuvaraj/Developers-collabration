import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../../services/api";

export function useRetryDelay() {
  const [retryAt, setRetryAt] = useState<number>();
  useEffect(() => {
    if (!retryAt) return;
    const check = () => {
      if (retryAt <= Date.now()) setRetryAt(undefined);
    };
    const timer = window.setInterval(check, 1000);
    check();
    return () => window.clearInterval(timer);
  }, [retryAt]);
  const observe = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.retryAt) setRetryAt(error.retryAt);
  }, []);
  return { blocked: Boolean(retryAt), observe };
}
