import type { Knock } from "@/lib/api";

interface RoomKnockApi {
  createKnock: (payload: { nestId: string }) => Promise<{ knock: Pick<Knock, "id"> }>;
  dismissKnock: (id: string) => Promise<unknown>;
}

interface Send {
  cancelled: boolean;
  done: boolean;
}

/**
 * The room knocks this window has sent or taken back. It outlives the threshold, so a
 * knock cancelled before the server answered stays cancelled after you leave the page.
 * `room` names the account and the room together.
 */
export function createRoomKnocks(api: RoomKnockApi) {
  const latest = new Map<string, Send>();
  const sentHere = new Set<string>();
  const takenBack = new Set<string>();

  const takeBack = (id: string) => {
    takenBack.add(id);
    sentHere.delete(id);
    // Even if this does not reach the server, the knock is ignored here from now on.
    void api.dismissKnock(id).catch(() => undefined);
  };

  return {
    /** The knock's id, or null when it was cancelled before the server answered. */
    async send(room: string, nestId: string): Promise<string | null> {
      const attempt: Send = { cancelled: false, done: false };
      latest.set(room, attempt);
      try {
        const { knock } = await api.createKnock({ nestId });
        if (attempt.cancelled) {
          // A second knock sent meanwhile is the same one on the server: leave it then.
          if (latest.get(room)?.cancelled) takeBack(knock.id);
          return null;
        }
        takenBack.delete(knock.id);
        sentHere.add(knock.id);
        return knock.id;
      } finally {
        attempt.done = true;
      }
    },

    cancel(room: string, knockId: string | null) {
      const attempt = latest.get(room);
      if (attempt) attempt.cancelled = true;
      if (knockId) takeBack(knockId);
    },

    /**
     * The knock to follow: the tracked one, or your pending knock on this room. `own` says
     * this window sent it, and only such a knock may take you into the room by itself. One
     * found from an earlier run or another device waits for you to press Join.
     */
    find(room: string, knocks: readonly Knock[], trackedId: string | null, nestId: string, selfId: string | undefined): { knock: Knock; own: boolean } | null {
      const attempt = latest.get(room);
      if (attempt?.cancelled && !attempt.done) return null;
      const knock = trackedId
        ? knocks.find((item) => item.id === trackedId)
        : knocks.find((item) => item.nestId === nestId && item.fromUserId === selfId && item.status === "pending");
      if (!knock || takenBack.has(knock.id)) return null;
      return { knock, own: sentHere.has(knock.id) };
    },
  };
}
