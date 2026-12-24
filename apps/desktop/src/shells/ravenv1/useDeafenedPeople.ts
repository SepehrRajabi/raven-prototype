import { useEffect, useMemo } from "react";
import type { SessionSummary } from "@/lib/api";
import { audioCommands } from "@/lib/audio";

/**
 * Tell the audio engine whom a moderator deafened in this call. It then refuses them your
 * audio on every connection, not only the one their Raven listens with.
 */
export function useDeafenedPeople(session: SessionSummary | null | undefined) {
  const deafened = useMemo(
    () => (session?.participants ?? []).filter((participant) => participant.serverDeafened).map((participant) => participant.userId).sort().join(","),
    [session],
  );
  useEffect(() => {
    void audioCommands.setDeafenedPeople(deafened ? deafened.split(",") : []).catch(() => undefined);
  }, [deafened]);
}
