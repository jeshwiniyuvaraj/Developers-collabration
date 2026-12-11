import { useCallback, useEffect, useState } from "react";
import { ApiError, errorMessage, isAbort } from "../../services/api";

type Resource<T> =
  | { state: "loading" }
  | { state: "ready"; data: T }
  | { state: "error"; error: string; code?: string };

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [version, setVersion] = useState(0);
  const [resource, setResource] = useState<Resource<T>>({ state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResource({ state: "ready", data });
      })
      .catch((error) => {
        if (!controller.signal.aborted && !isAbort(error)) {
          setResource({
            state: "error",
            error: errorMessage(error),
            code: error instanceof ApiError ? error.code : undefined,
          });
        }
      });
    return () => controller.abort();
  }, [load, version]);

  const retry = useCallback(() => {
    setResource({ state: "loading" });
    setVersion((value) => value + 1);
  }, []);

  return { resource, retry };
}
