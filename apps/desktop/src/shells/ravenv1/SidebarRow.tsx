import { useRef, type ReactNode } from "react";
import { Loader2, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ON_ROW, type RowMenuItem } from "./rowChrome";

/**
 * The one shape of a sidebar row: the whole row opens it, and only its buttons do something
 * else. Every row's leading mark starts on the same edge and its end stops on the same edge.
 */
export function SidebarRow({
  label,
  title,
  onOpen,
  onContextMenu,
  active = false,
  tall = false,
  nested = false,
  disabled = false,
  className,
  leading,
  children,
  end,
}: {
  /** What a screen reader hears for the row. */
  label: string;
  title?: string;
  onOpen: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  active?: boolean;
  /** Two lines. */
  tall?: boolean;
  /** A room under its space. */
  nested?: boolean;
  disabled?: boolean;
  className?: string;
  leading?: ReactNode;
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div
      data-sidebar-row
      onContextMenu={onContextMenu}
      className={cn(
        "group/row relative flex w-full items-center gap-2.5 rounded-control px-2.5 text-muted-foreground transition-colors",
        tall ? "h-[46px]" : "h-9",
        nested && "pl-[26px]",
        active ? "bg-secondary text-foreground" : "hover:bg-secondary/60",
        className,
      )}
    >
      <button
        type="button"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        title={title}
        disabled={disabled}
        onClick={onOpen}
        className="absolute inset-0 rounded-control focus-visible:-outline-offset-2 disabled:cursor-progress"
      />
      {leading ? <span className="pointer-events-none flex shrink-0 items-center">{leading}</span> : null}
      <span className="pointer-events-none min-w-0 flex-1">{children}</span>
      {end ? <span className="pointer-events-none relative flex shrink-0 items-center gap-1.5 [&_button]:pointer-events-auto">{end}</span> : null}
    </div>
  );
}

/** A name in its own direction, starting on the same edge as its neighbours and cut at its own end. */
export function RowName({ children, strong, className }: { children: string; strong?: boolean; className?: string }) {
  return (
    <bdi dir="auto" className={cn("block truncate text-left text-body", strong && "font-semibold text-foreground", className)}>
      {children}
    </bdi>
  );
}

/** The one button in Raven drawn in the live colour: it takes you to the people who are live. */
export function JoinButton({ name, offer, onJoin, shown }: { name: string; offer: "join" | "entering" | null; onJoin: () => void; /** Keeps it up while the row's menu is open. */ shown?: boolean }) {
  if (offer === "entering") return <Loader2 role="img" aria-label={`Joining ${name}`} className="h-4 w-4 animate-spin text-muted-foreground" />;
  if (offer !== "join") return null;
  return (
    <button
      type="button"
      aria-label={`Join ${name}`}
      onClick={onJoin}
      className={cn("h-[26px] shrink-0 items-center rounded-full bg-live px-[11px] text-small font-semibold text-live-foreground transition-[filter] hover:brightness-110", shown ? "flex" : ON_ROW)}
    >
      Join
    </button>
  );
}

/**
 * A row's menu, from its "…" button or a right-click on the row (the row opens it by setting
 * `open`). Closing it gives focus back to the row, whose button is always there to take it.
 */
export function RowMenu({ name, items, note, open, onOpenChange }: { name: string; items: RowMenuItem[]; /** Something to read under the entries. */ note?: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          ref={trigger}
          type="button"
          aria-label={`More for ${name}`}
          className={cn("h-7 w-7 shrink-0 items-center justify-center rounded-control text-subtle transition-colors hover:bg-accent hover:text-foreground", open ? "flex" : ON_ROW)}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={note ? "w-60" : undefined}
        onCloseAutoFocus={(event) => {
          const row = trigger.current?.closest("[data-sidebar-row]")?.querySelector("button");
          if (!row) return;
          event.preventDefault();
          row.focus({ preventScroll: true });
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem key={item.label} onSelect={item.onSelect}>
            {item.icon}
            {item.label}
          </DropdownMenuItem>
        ))}
        {note ? <p className="mt-1 border-t border-border px-2.5 pb-1.5 pt-2 text-caption text-muted-foreground">{note}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
