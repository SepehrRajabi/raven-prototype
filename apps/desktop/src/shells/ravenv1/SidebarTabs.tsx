import { useEffect, useRef } from "react";
import { Avatar } from "@/components/ui/avatar";
import { api } from "@/lib/api";
import { unreadLabel } from "@/lib/chat/reducer";
import { cn } from "@/lib/utils";
import { peopleTabWords, spacesTabWords, waitingFaces, type SidebarLens, type Waiter } from "./sidebarLens";
import type { UILabelCopy } from "./state";

const TABS: SidebarLens[] = ["places", "people"];

/**
 * Spaces | People, at the top of the sidebar. Everything below belongs to the open one; the
 * closed one carries what waits in it. Each takes half whatever it carries, so nothing moves
 * when a message arrives.
 */
export function SidebarTabs({
  labels,
  lens,
  waiting,
  newRooms,
  panelId,
  onChange,
}: {
  labels: UILabelCopy;
  lens: SidebarLens;
  /** Who waits on the People tab. */
  waiting: readonly Waiter[];
  /** How many rooms have new messages on the Spaces tab. */
  newRooms: number;
  panelId: string;
  onChange: (lens: SidebarLens) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Sidebar"
      className="relative flex gap-0.5 rounded-card bg-card p-[3px]"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = lens === "places" ? "people" : "places";
        onChange(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
      }}
    >
      <span aria-hidden className={cn("absolute inset-y-[3px] left-[3px] w-[calc(50%-4px)] rounded-[9px] bg-accent transition-transform duration-200 ease-out", lens === "people" && "translate-x-[calc(100%+2px)]")} />
      {TABS.map((tab) => {
        const selected = lens === tab;
        const words = tab === "places" ? spacesTabWords(newRooms, labels) : peopleTabWords(waiting);
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            data-tab={tab}
            aria-selected={selected}
            aria-controls={panelId}
            aria-label={selected ? undefined : words}
            title={!selected && tab === "people" && waiting.length ? waiting.map((waiter) => waiter.name).join("\n") : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab)}
            className={cn("relative flex h-8 min-w-0 flex-1 items-center justify-center gap-[7px] rounded-[9px] text-body font-medium transition-colors", selected ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
          >
            <span className="truncate">{tab === "places" ? labels.treePlural : "People"}</span>
            {selected ? null : tab === "places" ? <RoomsMark count={newRooms} /> : <PeopleMark waiting={waiting} />}
          </button>
        );
      })}
    </div>
  );
}

function RoomsMark({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span aria-hidden className="grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-foreground px-[5px] text-caption font-semibold tabular-nums text-background">
      {unreadLabel(count)}
    </span>
  );
}

function PeopleMark({ waiting }: { waiting: readonly Waiter[] }) {
  // Faces already there when the tab first draws just appear; only a newcomer comes in.
  const seen = useRef<Set<string> | null>(null);
  const before = seen.current;
  useEffect(() => {
    seen.current = new Set(waiting.map((waiter) => waiter.key));
  }, [waiting]);
  if (!waiting.length) return null;
  const { faces, more } = waitingFaces(waiting);
  return (
    <span aria-hidden className="flex shrink-0 items-center">
      {faces.map((waiter, index) => (
        <span key={waiter.key} className={cn("flex rounded-full outline outline-2 outline-foreground", index > 0 && "-ml-[3px]", before && !before.has(waiter.key) && "animate-pop-in")} style={{ zIndex: faces.length - index }}>
          <WaiterAvatar waiter={waiter} className="h-[22px] w-[22px] text-[10px]" />
        </span>
      ))}
      {more ? <span className="ml-1.5 text-caption font-semibold tabular-nums text-foreground">+{more}</span> : null}
    </span>
  );
}

export function WaiterAvatar({ waiter, className }: { waiter: Waiter; className?: string }) {
  if (waiter.conversation?.kind === "raven") return <img src="/favicon.png" alt="" className={cn("rounded-full bg-secondary object-contain p-0.5", className)} />;
  return <Avatar name={waiter.name} person={waiter.personId} src={waiter.personId ? api.userAvatarUrl(waiter.personId) : undefined} className={className} />;
}
