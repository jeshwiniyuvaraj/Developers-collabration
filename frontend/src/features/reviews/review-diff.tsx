import { useEffect, useState } from "react";
import { Notice } from "../../components/common/form";
import { ApiError, errorMessage, isAbort } from "../../services/api";
import { reviewApi } from "./reviews-api";
import { useRetryDelay } from "./use-retry-delay";
import type { ChangedFile, DiffPage } from "./reviews-api";

type Line = {
  kind: "added" | "removed" | "context" | "header";
  text: string;
  source?: number;
  destination?: number;
};
export function parsePatch(patch: string) {
  let old = 0,
    newLine = 0,
    oldLeft = 0,
    newLeft = 0;
  let inHunk = false;
  let complete = true;
  const lines: Line[] = [];
  for (const text of patch.replace(/\n$/, "").split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (header) {
      if (oldLeft !== 0 || newLeft !== 0) complete = false;
      [old, oldLeft, newLine, newLeft] = [
        Number(header[1]),
        Number(header[2] ?? 1),
        Number(header[3]),
        Number(header[4] ?? 1),
      ];
      if (![old, oldLeft, newLine, newLeft].every(Number.isSafeInteger))
        return { lines, complete: false };
      inHunk = true;
      lines.push({ kind: "header", text });
    } else if (inHunk && text.startsWith("+") && newLeft > 0) {
      newLeft--;
      lines.push({
        kind: "added",
        text: text.slice(1),
        destination: newLine++,
      });
    } else if (inHunk && text.startsWith("-") && oldLeft > 0) {
      oldLeft--;
      lines.push({ kind: "removed", text: text.slice(1), source: old++ });
    } else if (inHunk && text.startsWith(" ") && oldLeft > 0 && newLeft > 0) {
      oldLeft--;
      newLeft--;
      lines.push({
        kind: "context",
        text: text.slice(1),
        source: old++,
        destination: newLine++,
      });
    } else if (inHunk && text === "\\ No newline at end of file") {
      lines.push({ kind: "header", text });
    } else {
      complete = false;
    }
  }
  return {
    lines,
    complete: complete && inHunk && oldLeft === 0 && newLeft === 0,
  };
}

function Patch({ file }: { file: ChangedFile }) {
  const patch = file.patch ? parsePatch(file.patch) : undefined;
  if (!patch)
    return (
      <p>
        {file.changes === 0
          ? "This file has no line changes."
          : file.unavailable_reason === "display_limit"
            ? "The patch exceeds the display limit."
            : "GitHub did not supply a displayable patch."}
      </p>
    );
  return (
    <>
      {!patch.complete && <Notice>The available patch is incomplete.</Notice>}
      <div
        className="review-patch"
        role="region"
        tabIndex={0}
        aria-label={"Diff for " + file.filename}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Old</th>
              <th scope="col">New</th>
              <th scope="col">Change</th>
              <th scope="col">Code</th>
            </tr>
          </thead>
          <tbody>
            {patch.lines.map((line, index) => (
              <tr key={index} data-kind={line.kind}>
                <td>{line.source}</td>
                <td>{line.destination}</td>
                <td>{line.kind === "header" ? "Hunk" : line.kind}</td>
                <td>
                  <code>{line.text}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ChangedFiles({
  id,
  enabled,
  onRevision,
  onAccessLoss,
}: {
  id: string;
  enabled: boolean;
  onRevision: (page: DiffPage | undefined) => void;
  onAccessLoss: (error: unknown) => void;
}) {
  const [cursor, setCursor] = useState<string>();
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<DiffPage>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const { blocked, observe } = useRetryDelay();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void reviewApi
      .files(id, cursor, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setData(page);
        onRevision(page);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted || isAbort(failure)) return;
        if (
          failure instanceof ApiError &&
          failure.code === "REVIEW_REVISION_STALE"
        ) {
          setData(undefined);
          onRevision(undefined);
        }
        setError(errorMessage(failure));
        observe(failure);
        onAccessLoss(failure);
      });
    return () => controller.abort();
  }, [id, enabled, cursor, version, onRevision, onAccessLoss, observe]);
  const file =
    data?.items.find((item) => item.filename === name) ?? data?.items[0];
  if (!enabled) return null;
  return (
    <section className="tile review-panel">
      <div className="heading-row">
        <h2>Changed files</h2>
        <button
          type="button"
          className="secondary"
          disabled={blocked}
          onClick={() => {
            setCursor(undefined);
            setData(undefined);
            setError("");
            onRevision(undefined);
            setVersion((value) => value + 1);
          }}
        >
          Refresh comparison
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
      {!data && !error && (
        <div className="list-loading" role="status">
          Loading changed files…
        </div>
      )}
      {data && (
        <>
          <p>
            Base <code>{data.base_sha.slice(0, 12)}</code> · Head{" "}
            <code>{data.head_sha.slice(0, 12)}</code>
          </p>
          {data.coverage.state !== "available" && (
            <Notice>GitHub returned an incomplete changed-file list.</Notice>
          )}
          {data.items.length === 0 && (
            <p>This comparison has no changed files.</p>
          )}
          <div className="review-diff-layout">
            <ul className="review-files" aria-label="Files in comparison">
              {data.items.map((item) => (
                <li key={item.filename}>
                  <button
                    type="button"
                    className="secondary"
                    aria-pressed={file?.filename === item.filename}
                    onClick={() => setName(item.filename)}
                  >
                    <span>{item.filename}</span>
                    <small>
                      {item.status === "removed" ? "Deleted" : item.status} · +
                      {item.additions} / −{item.deletions}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
            {file && (
              <div className="review-file">
                <h3>{file.filename}</h3>
                {file.previous_filename && (
                  <p>
                    Renamed from <code>{file.previous_filename}</code>
                  </p>
                )}
                <Patch file={file} />
              </div>
            )}
          </div>
          {data.next_cursor && (
            <button
              type="button"
              className="secondary"
              disabled={blocked}
              onClick={() => {
                setError("");
                setCursor(data.next_cursor ?? undefined);
              }}
            >
              Next files
            </button>
          )}
        </>
      )}
    </section>
  );
}
