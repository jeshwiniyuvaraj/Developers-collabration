// Capture once before the router mounts. Email fragments stay outside HTTP requests.
let token: { purpose: "verify" | "reset"; value: string } | undefined;

export function captureEmailToken() {
  const url = new URL(window.location.href);
  const purpose =
    url.pathname === "/auth/verify"
      ? "verify"
      : url.pathname === "/auth/reset"
        ? "reset"
        : undefined;
  if (!purpose) return;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const values = [
    ...url.searchParams.getAll("token"),
    ...fragment.getAll("token"),
  ];
  if (!values.length) return;
  if (
    values.length === 1 &&
    values[0] &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(values[0])
  )
    token = { purpose, value: values[0] };
  url.searchParams.delete("token");
  fragment.delete("token");
  url.hash = fragment.toString();
  window.history.replaceState(
    window.history.state,
    "",
    url.pathname + url.search + url.hash,
  );
}

export function takeEmailToken(purpose: "verify" | "reset") {
  const value = token?.purpose === purpose ? token.value : undefined;
  token = undefined;
  return value;
}
