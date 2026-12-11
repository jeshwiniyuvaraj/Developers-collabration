let invitation: { id: string; token: string } | undefined;

export function captureInviteToken() {
  const url = new URL(window.location.href);
  const match = /^\/invitations\/([0-9a-f-]{36})$/i.exec(url.pathname);
  const id = match?.[1];
  if (!id) return;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const secrets = fragment.getAll("token");
  const token = secrets[0];
  if (
    !url.searchParams.has("token") &&
    secrets.length === 1 &&
    token &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token)
  )
    invitation = { id, token };
  if (url.hash || url.searchParams.has("token")) {
    url.searchParams.delete("token");
    window.history.replaceState(
      window.history.state,
      "",
      url.pathname + url.search,
    );
  }
}

export function takeInviteToken(id: string | undefined) {
  const value = invitation?.id === id ? invitation?.token : undefined;
  invitation = undefined;
  return value;
}
