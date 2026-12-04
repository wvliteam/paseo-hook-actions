export const LIMIT_CODE = "session_turn_limit_exceeded";

/** Prefer the containing envelope only when both sources describe the same failure. */
export function correlatedFailure(error: { code?: string; message: string }, snapshotMessage?: string | null) {
  const candidates = [error];
  let message = error.message;
  if (snapshotMessage && message && (snapshotMessage.includes(message) || message.includes(snapshotMessage))) {
    candidates.push({ message: snapshotMessage });
    if (snapshotMessage.length > message.length) message = snapshotMessage;
  }
  return { candidates, error: { ...error, message } };
}

export function errorCodes(error: { code?: string; message: string }): Set<string> {
  const codes = new Set<string>();
  if (error.code) codes.add(error.code);
  const message = error.message.slice(0, 65536);
  try {
    const parsed: unknown = JSON.parse(message);
    const visit = (value: unknown, depth: number) => {
      if (depth > 12 || !value || typeof value !== "object") return;
      if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
      for (const [key, child] of Object.entries(value)) {
        if (key === "code" && typeof child === "string") codes.add(child);
        else visit(child, depth + 1);
      }
    };
    visit(parsed, 0);
  } catch { /* Wrapped provider errors are matched against their raw text below. */ }
  for (const match of message.matchAll(/"code"\s*:\s*"([^"]{1,128})"/g)) codes.add(match[1]);
  return codes;
}
