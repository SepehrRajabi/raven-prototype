import { ArrowRight, LogIn, MoreHorizontal, Settings } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { LauncherNest, Nest } from "@/lib/api";
import { cn } from "@/lib/utils";
import { canChangeRoom, openRoomSettings, outsideLine, roomMenuEntries } from "../roomSettings";
import type { RavenShellData, RavenView } from "../state";
import { nestView } from "./shared";

/**
 * A voice room's "…": the way in, its settings for whoever may change them, and, for
 * everyone who can see the room, what people outside it see. The space page puts it on each
 * room; the call's header and the room's outside page place it too. With nothing to say or
 * do it draws nothing.
 */
export function RoomMenu({
  nest,
  data,
  here = false,
  showing = false,
  onJoin,
  onNavigate,
  open,
  onOpenChange,
  className,
}: {
  nest: Nest | LauncherNest;
  data: RavenShellData;
  /** You are in this room. */
  here?: boolean;
  /** This room's page is what is on screen, so opening it is not offered. */
  showing?: boolean;
  /** Present when a one-click Join can start from here. */
  onJoin?: () => void;
  onNavigate?: (view: RavenView) => void;
  /** Set both to open it from a right-click as well. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const mayChange = canChangeRoom(nest, nest.treeId ? data.getTreeDetails(nest.treeId) : undefined, data.user?.id);
  const entries = roomMenuEntries({ kind: "voice", here, showing: showing || !onNavigate, canJoin: Boolean(onJoin), mayChange });
  const line = outsideLine(nest, Boolean(data.serverProperties.properties.outsideView), data.labels.nestSingular);
  if (!entries.length && !line) return null;
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More for ${nest.name}`}
          className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-[color,background-color,opacity] hover:bg-accent hover:text-foreground", className)}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {entries.includes("look") || entries.includes("back") ? (
          <DropdownMenuItem onSelect={() => onNavigate?.(nestView(nest))}>
            <ArrowRight className="text-muted-foreground" />
            {entries.includes("back") ? "Go back in" : "Look in"}
          </DropdownMenuItem>
        ) : null}
        {entries.includes("join") ? (
          <DropdownMenuItem onSelect={onJoin}>
            <LogIn className="text-muted-foreground" />
            Join
          </DropdownMenuItem>
        ) : null}
        {entries.includes("settings") ? (
          <DropdownMenuItem onSelect={() => openRoomSettings({ kind: "voice", id: nest.id })}>
            <Settings className="text-muted-foreground" />
            {data.labels.nestSingular} settings
          </DropdownMenuItem>
        ) : null}
        {line ? (
          <div className={cn("space-y-1 px-2.5 py-1.5 text-caption text-muted-foreground", entries.length && "mt-1 border-t border-border pt-2")}>
            <p>{line.now}</p>
            {line.pending ? <p>{line.pending}</p> : null}
          </div>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
