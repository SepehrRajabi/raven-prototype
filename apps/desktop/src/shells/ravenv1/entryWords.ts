import type { ApiError } from "@/lib/api";
import { NestEntryFailure, type NestEntryPending } from "./nestEntry";

/** The dock's short line for a join on its way. */
export function entryTitle(pending: NestEntryPending | null): string {
  if (pending?.phase === "counting") return `Joining in ${pending.secondsLeft}`;
  return pending?.phase === "opening" ? "Joining" : "Connecting";
}

/**
 * What is true for you and the people inside at this moment. Said only where it holds: an
 * older server tells people before you are connected.
 */
export function entryLine(pending: NestEntryPending | null): string {
  if (!pending) return "";
  if (pending.phase === "counting") {
    return pending.legacy
      ? `You join in ${pending.secondsLeft}. People inside have been told.`
      : `Connected. You join in ${pending.secondsLeft}. Until then nobody hears you, and you hear nobody.`;
  }
  if (pending.phase === "connecting" && !pending.legacy) return "Connecting. Nobody has been told yet.";
  return pending.phase === "connecting" ? "Connecting." : "Joining.";
}

/** The error under a failed entry: what the server or the connection said. */
export function entryCause(failure: unknown): unknown {
  return failure instanceof NestEntryFailure ? failure.cause : failure;
}

/** Told by its shape, so these words can be tested without the API client. */
function isApiError(cause: unknown): cause is ApiError {
  return cause instanceof Error && typeof (cause as Partial<ApiError>).status === "number";
}

export function refusedForKnock(failure: unknown): boolean {
  const cause = entryCause(failure);
  return isApiError(cause) && cause.reasonCode === "knock_required";
}

/** What to say when a join did not land. A refusal from the server is already written for people. */
export function entryFailureWords(failure: unknown, roomName: string): { title: string; description?: string } {
  const cause = entryCause(failure);
  if (isApiError(cause) && cause.status >= 400 && cause.status < 500 && cause.status !== 409) return { title: cause.message };
  const told = failure instanceof NestEntryFailure ? failure.peopleTold : "unknown";
  const inside = told === false ? "Nobody inside was told. " : told === true ? "People inside were told you were coming, and now that you’re not. " : "";
  return { title: `Couldn’t connect to ${roomName}.`, description: `${inside}Check your connection and join again.` };
}
