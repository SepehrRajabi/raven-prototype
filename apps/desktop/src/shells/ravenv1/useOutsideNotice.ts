import { useEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { eventStream } from "@/lib/eventStream";
import { outsideNotice } from "./roomSettings";
import type { RavenShellData } from "./state";

/**
 * The server tells the people inside a room when someone changes what it shows outside.
 * They are told in words, once, so nobody is made more visible without knowing it.
 */
export function useOutsideNotice({ data, activeNestId }: { data: Pick<RavenShellData, "labels">; activeNestId: string | null | undefined }) {
  const latest = useRef({ activeNestId, noun: data.labels.nestSingular });
  latest.current = { activeNestId, noun: data.labels.nestSingular };
  useEffect(
    () =>
      eventStream.subscribe({
        onNestUpdate: (update) => {
          const nestId = update.nestId;
          if (update.type !== "nest.outside_changed" || !nestId || nestId !== latest.current.activeNestId) return;
          void api
            .getNest(nestId)
            .then(({ nest }) => {
              if (nest.outside) toast(outsideNotice(nest.name, latest.current.noun, nest.outside, nest.outsidePending));
            })
            .catch(() => undefined);
        },
      }),
    [],
  );
}
