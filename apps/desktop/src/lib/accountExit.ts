export type MessageChoice = "erase" | "keep";

/** The file's own name from the path the save dialog returned, for the toast. */
export function savedFileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** The delete button is live only when every question is answered. */
export function canDeleteAccount(input: { choice: MessageChoice | null; typed: string; username: string; password: string }): boolean {
  return input.choice !== null && input.typed === input.username && input.password.length > 0;
}

/** The clock time to try again at, in the reader's own clock, from a `Retry-After` in seconds. */
export function retryTime(retryAfterSeconds: number, now: Date): string {
  const at = new Date(now.getTime() + Math.max(retryAfterSeconds, 0) * 1000);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** What to tell someone whose copy was not saved. `message` is the engine's own sentence. */
export function exportErrorText(error: { code: string; message: string; retryAfterSeconds?: number }, now: Date): string {
  if (error.code === "wait" && error.retryAfterSeconds !== undefined) return `You’ve downloaded 3 copies this hour. Try again at ${retryTime(error.retryAfterSeconds, now)}.`;
  return `Couldn’t save your copy. ${error.message}`;
}

/** What to tell someone whose account was not deleted. */
export function deleteErrorText(error: { status?: number; message: string }): string {
  if (error.status === 403) return "That isn’t your password. Your account wasn’t deleted.";
  return `Couldn’t delete your account. Nothing was changed. ${error.message}`;
}
