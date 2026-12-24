import { createContext, useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SheetMotion } from "./sheetMotion";

const MotionContext = createContext<SheetMotion | null>(null);

/** Moves the messages and the message box together. Only inside a ChatPane. */
export function useSheetMotion(): SheetMotion {
  const motion = useContext(MotionContext);
  if (!motion) throw new Error("A message list needs a ChatPane around it");
  return motion;
}

/**
 * A conversation's messages with the message box over their end. The list has the whole
 * height and keeps room for the box under its last message, so a box that grows or shrinks
 * never resizes the list. Put a MessageList and a ChatFoot in it.
 */
export function ChatPane({ active = true, className, children }: { /** This conversation is the one on screen. */ active?: boolean; className?: string; children: ReactNode }) {
  const motion = useMemo(() => new SheetMotion(), []);
  useLayoutEffect(() => motion.setActive(active), [motion, active]);
  useEffect(() => () => motion.dispose(), [motion]);
  return (
    <MotionContext.Provider value={motion}>
      <div ref={motion.setPane} data-chat-pane className={cn("relative min-h-0 flex-1 overflow-hidden", className)}>
        {children}
      </div>
    </MotionContext.Provider>
  );
}

/** What stands under the messages: the message box, or a line saying why there is none. */
export function ChatFoot({ children }: { children: ReactNode }) {
  const motion = useSheetMotion();
  return (
    <div ref={motion.setFoot} className="absolute inset-x-0 bottom-0 z-[1]">
      <div data-foot-plate aria-hidden className="absolute inset-0 bg-card" />
      <div className="relative">{children}</div>
    </div>
  );
}
