import type { AudioConnectionStatus } from "@/lib/audio";

export interface PublishStateInput {
  /** The source is chosen to be sent in calls. */
  chosen: boolean;
  connection: AudioConnectionStatus;
  muted: boolean;
  /** A moderator, or a listen-only room, has taken sending away. */
  revoked: boolean;
  inputFailed: boolean;
}

/**
 * What a source in the Mixer is doing for other people. "Live" means it is being sent right
 * now; a source chosen outside a call is only "Ready".
 */
export function publishState({ chosen, connection, muted, revoked, inputFailed }: PublishStateInput): { label: string; live: boolean; detail: string } {
  if (!chosen) return { label: "Publish", live: false, detail: "Not sent in calls" };
  if (inputFailed) return { label: "Input unavailable", live: false, detail: "Nothing from this source is being sent" };
  if (connection === "disconnected") return { label: "Ready", live: false, detail: "Nothing is being sent. It will be when you join a call" };
  if (connection !== "connected") return { label: "Connecting…", live: false, detail: "Not being sent yet" };
  if (muted || revoked) return { label: "Muted", live: false, detail: "Others hear nothing from this source" };
  return { label: "Live", live: true, detail: "Being sent to the call" };
}
