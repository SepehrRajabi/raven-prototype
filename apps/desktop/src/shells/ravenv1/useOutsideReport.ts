import { useEffect, useRef } from "react";
import { api, type NestOutsideSettings } from "@/lib/api";
import { createOutsideReporter } from "./outsideReport";

const NOTHING: NestOutsideSettings = { names: false, speaking: false, muted: false, camera: false, screen: false };

/** Keeps the people outside your room as informed as the room's own setting allows, and no more. */
export function useOutsideReport({ nestId, outside, speaking, muted, camera, screen }: { nestId: string | null; outside: NestOutsideSettings | undefined; speaking: boolean; muted: boolean; camera: boolean; screen: boolean }) {
  const reporter = useRef<ReturnType<typeof createOutsideReporter> | null>(null);
  // A new call, or one that came back after a drop, starts from nothing sent.
  useEffect(() => {
    if (!nestId) return;
    const current = createOutsideReporter((report) => api.reportOutsideState(nestId, report));
    reporter.current = current;
    return () => {
      current.stop();
      reporter.current = null;
    };
  }, [nestId]);
  const shown = outside ?? NOTHING;
  useEffect(() => {
    reporter.current?.update({ speaking, muted, camera, screen }, { names: shown.names, speaking: shown.speaking, muted: shown.muted, camera: shown.camera, screen: shown.screen });
  }, [camera, muted, nestId, screen, shown.camera, shown.muted, shown.names, shown.screen, shown.speaking, speaking]);
}
