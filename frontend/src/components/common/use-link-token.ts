import { useEffect, useState } from "react";

export function useLinkToken(
  capture: () => void,
  take: () => string | undefined,
) {
  const [token, setToken] = useState(take);
  useEffect(() => {
    function readLink() {
      capture();
      const incoming = take();
      if (incoming) setToken(incoming);
    }
    // Adding a fragment to the current URL may navigate without reloading the SPA.
    window.addEventListener("hashchange", readLink);
    readLink();
    return () => window.removeEventListener("hashchange", readLink);
  }, [capture, take]);
  return [token, setToken] as const;
}
