type PatchProblem = "invalid_patch" | "provider_truncated";

export function patchProblem(patch: string): PatchProblem | null {
  if (patch.includes("\0")) return "invalid_patch";
  let old = 0;
  let next = 0;
  let hunk = false;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match) {
      if (old || next) return "provider_truncated";
      old = Number(match[2] ?? 1);
      next = Number(match[4] ?? 1);
      if (
        ![old, next, Number(match[1]), Number(match[3])].every(
          Number.isSafeInteger,
        )
      )
        return "invalid_patch";
      hunk = true;
    } else if (!hunk) {
      return "invalid_patch";
    } else if (line.startsWith("+") && next > 0) {
      next--;
    } else if (line.startsWith("-") && old > 0) {
      old--;
    } else if (line.startsWith(" ") && old > 0 && next > 0) {
      old--;
      next--;
    } else if (line !== "\\ No newline at end of file") {
      return "invalid_patch";
    }
  }
  return old || next ? "provider_truncated" : null;
}
