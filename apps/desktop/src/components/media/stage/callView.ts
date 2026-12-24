import { useCallback, useState } from "react";
import type { CallView } from "./layouts";

/** The view each person picks for themselves. Kept on this device and never sent. */
const KEY = "raven.callView";
export const DEFAULT_CALL_VIEW: CallView = "drops";
const VIEWS: readonly CallView[] = ["drops", "table", "close", "voices"];

export function parseCallView(value: string | null): CallView {
  return VIEWS.find((view) => view === value) ?? DEFAULT_CALL_VIEW;
}

export function useCallView() {
  const [view, setView] = useState<CallView>(() => {
    try {
      return parseCallView(localStorage.getItem(KEY));
    } catch {
      return DEFAULT_CALL_VIEW;
    }
  });
  const choose = useCallback((next: CallView) => {
    setView(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // The choice still holds until Raven closes.
    }
  }, []);
  return [view, choose] as const;
}
