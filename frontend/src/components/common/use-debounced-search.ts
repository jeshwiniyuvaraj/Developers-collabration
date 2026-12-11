import { useEffect, useRef, useState } from "react";

export function useDebouncedSearch(
  query: string,
  commit: (query: string) => void,
) {
  const [draft, setDraft] = useState(query);
  const timer = useRef<number | undefined>(undefined);

  function cancel() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }

  useEffect(() => {
    setDraft(query);
    return cancel;
  }, [query]);

  function update(value: string) {
    setDraft(value);
    cancel();
    const normalized = value.trim().normalize("NFC");
    if ([...normalized].length > 100 || /[\p{Cc}\p{Cs}]/u.test(normalized))
      return;
    if (normalized !== query)
      timer.current = window.setTimeout(() => commit(normalized), 300);
  }

  return { draft, update, cancel };
}
