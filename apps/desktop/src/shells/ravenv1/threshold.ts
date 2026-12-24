import type { NestDoor } from "@/lib/api";
import { LISTEN_ONLY_LINE } from "@/lib/roomAccessView";

/** Whether the threshold offers Knock instead of Join. The server has the last word. */
export function mustKnock({ door, peopleInside, canManage, selfInside }: { door: NestDoor | undefined; peopleInside: number; canManage: boolean; selfInside: boolean }): boolean {
  return door === "knock" && peopleInside > 0 && !canManage && !selfInside;
}

/** Everything that decides whether a one-click Join may go straight in. */
export interface JoinFacts {
  door: NestDoor | undefined;
  /** People in the room besides you, counted even where the room does not send their names. */
  peopleInside: number;
  canManage: boolean;
  selfInside: boolean;
  /** You may only listen there. */
  listenOnly: boolean;
  cameraSupported: boolean;
  cameraChosen: boolean;
  joinWithCameraOff: boolean;
  screenChosen: boolean;
  joinWithoutScreenSharing: boolean;
  /** App and computer sound published besides the microphone. */
  sounds: readonly { muted: boolean }[];
  /** You are in a call in another room. Leaving it ends your screen share and published sound. */
  moving: boolean;
}

/**
 * Whether a Join button opens the room's page first instead of going straight in: the door
 * asks for a knock, you may only listen, or your camera, screen or published sound would go
 * in with you. The microphone is not on this list; being heard is what joining is.
 */
export function joinOpensPage(facts: JoinFacts): boolean {
  if (mustKnock(facts) || facts.listenOnly) return true;
  if (facts.cameraSupported && facts.cameraChosen && !facts.joinWithCameraOff) return true;
  if (facts.moving) return false;
  return (facts.screenChosen && !facts.joinWithoutScreenSharing) || facts.sounds.some((sound) => !sound.muted);
}

/** What joining will reveal, as the threshold says it under the mic, camera and screen chips. */
export interface JoinSummaryInput {
  /** The mic will be live on arrival (a microphone exists, it is on, and no "join muted" setting holds it). */
  micOn: boolean;
  /** Push to talk key label when it is on; people then hear you only while it is held. */
  pushToTalkKey?: string | null;
  cameraOn: boolean;
  sharing: boolean;
  /** Apps (or "your computer") whose sound goes out on arrival, besides your mic. */
  sounds?: readonly string[];
  /** The tree the nest belongs to; a temporary nest has none. */
  treeName?: string;
  /** Sound, camera and screen are all held off here. */
  listenOnly?: boolean;
  /** Not every member of the tree can open this room. */
  limited?: boolean;
  /** The user's word for the room, in lower case. */
  nestLabel?: string;
}

export function joinSummary({ micOn, pushToTalkKey, cameraOn, sharing, sounds = [], treeName, listenOnly, limited, nestLabel }: JoinSummaryInput): { reveal: string; audience: string } {
  const hear = micOn ? (pushToTalkKey ? `hear you while you hold ${pushToTalkKey}` : "hear you") : null;
  const see = cameraOn && sharing ? "see you and your screen" : cameraOn ? "see you" : sharing ? "see your screen" : null;
  let reveal: string;
  if (listenOnly) reveal = LISTEN_ONLY_LINE;
  else if (hear && see) reveal = `People will ${hear} and ${see}.`;
  else if (hear) reveal = `People will ${hear}.`;
  else if (see) reveal = `You’ll join muted. People will ${see}.`;
  else reveal = "You’ll join muted with your camera off.";
  if (!listenOnly && sounds.length) {
    const named = sounds.length === 1 ? sounds[0] : `${sounds.slice(0, -1).join(", ")} and ${sounds[sounds.length - 1]}`;
    reveal += ` They’ll also hear sound from ${named}.`;
  }
  const audience = treeName && limited ? `Members of ${treeName} who can open this ${nestLabel ?? "room"} will see you arrive.` : treeName ? `Members of ${treeName} will see you arrive.` : "People invited or let in will see you arrive.";
  return { reveal, audience };
}
