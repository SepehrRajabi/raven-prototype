import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { subscribeNestUpdates } from "@/lib/eventStream";
import { createRoomKnocks } from "./roomKnock";

export type RoomKnockPhase = "idle" | "sending" | "waiting" | "declined" | "admitted";

const roomKnocks = createRoomKnocks({
  createKnock: (payload) => api.createKnock(payload),
  dismissKnock: (id) => api.dismissKnock(id),
});

/** Your knock on a room: sending it, waiting for someone inside, and hearing the answer. */
export function useRoomKnock(nestId: string, selfId: string | undefined, onAdmitted: () => void) {
  const [phase, setPhase] = useState<RoomKnockPhase>("idle");
  const knockId = useRef<string | null>(null);
  const admitted = useRef(onAdmitted);
  admitted.current = onAdmitted;
  const room = `${selfId ?? ""}:${nestId}`;
  // Replaced when the room changes and cleared on the way out, so a late answer for a
  // page you left does nothing.
  const visit = useRef<object | null>(null);

  const check = useCallback(async () => {
    const here = visit.current;
    const { knocks } = await api.listKnocks();
    if (!here || visit.current !== here) return;
    const found = roomKnocks.find(room, knocks, knockId.current, nestId, selfId);
    if (!found) return;
    const { knock, own } = found;
    if (knock.status === "pending") {
      knockId.current = knock.id;
      setPhase("waiting");
      return;
    }
    knockId.current = null;
    if (knock.status === "accepted") {
      setPhase("admitted");
      if (own) admitted.current();
    } else {
      setPhase(knock.status === "declined" ? "declined" : "idle");
    }
  }, [nestId, room, selfId]);

  useEffect(() => {
    visit.current = {};
    knockId.current = null;
    setPhase("idle");
    const quietly = () => void check().catch(() => undefined);
    quietly();
    const unsubscribe = subscribeNestUpdates((update) => {
      if (update.type.startsWith("knock.") || update.type === "stream.reconnected") quietly();
    });
    return () => {
      visit.current = null;
      unsubscribe();
    };
  }, [check]);

  const knock = useCallback(() => {
    const here = visit.current;
    setPhase("sending");
    roomKnocks.send(room, nestId).then(
      (id) => {
        if (!id || visit.current !== here) return;
        knockId.current = id;
        setPhase("waiting");
        // Someone inside may have answered before the server's reply arrived.
        void check().catch(() => undefined);
      },
      (err: unknown) => {
        if (visit.current !== here) return;
        setPhase("idle");
        toast({ title: "Your knock didn’t go through", description: err instanceof Error ? err.message : "Try again in a moment.", tone: "error" });
      },
    );
  }, [check, nestId, room]);

  const cancel = useCallback(() => {
    roomKnocks.cancel(room, knockId.current);
    knockId.current = null;
    setPhase("idle");
  }, [room]);

  return { phase, knock, cancel };
}
