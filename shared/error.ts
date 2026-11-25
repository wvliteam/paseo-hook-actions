export const LIMIT_CODE = "session_turn_limit_exceeded";
export function isTurnLimit(error: { code?: string; message: string }): boolean {
  if (error.code === LIMIT_CODE) return true;
  const message = error.message.slice(0, 65536);
  try {
    const value = JSON.parse(message);
    if (value?.error?.code === LIMIT_CODE || value?.code === LIMIT_CODE) return true;
  } catch { /* Providers often wrap the JSON in an HTTP error prefix. */ }
  return /(^|[^a-zA-Z0-9_])session_turn_limit_exceeded([^a-zA-Z0-9_]|$)/.test(message);
}
