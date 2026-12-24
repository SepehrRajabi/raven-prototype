import { Button } from "@/components/ui/button";
import { entryTitle } from "./entryWords";
import type { NestEntryPending } from "./nestEntry";

/**
 * A join on its way, in the dock on every page. The fill runs across once while the seconds
 * count; before that there is no telling how long connecting takes, so only the word says it.
 */
export function DockEntry({ name, pending, onOpen, onCancel }: { name: string; pending: NestEntryPending | null; onOpen: () => void; onCancel: () => void }) {
  const title = entryTitle(pending);
  return (
    <div className="relative flex h-11 min-w-0 animate-fade-in items-center gap-3 overflow-hidden rounded-card bg-card pl-3.5 pr-1.5">
      <EntryFill pending={pending} />
      {/* Wide enough for the longest title, so nothing shifts as it changes. */}
      <button type="button" onClick={onOpen} aria-label={`${title}, ${name}. Open its page`} className="relative w-[136px] min-w-0 text-left">
        <span role="status" className="block text-small font-medium tabular-nums">{title}</span>
        <bdi dir="auto" title={name} className="block truncate text-left text-caption text-muted-foreground">{name}</bdi>
      </button>
      <Button variant="secondary" size="sm" className="relative" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

function EntryFill({ pending }: { pending: NestEntryPending | null }) {
  if (pending?.phase === "opening") return <span aria-hidden className="absolute inset-0 bg-live/20" />;
  if (pending?.phase !== "counting") return null;
  return <span aria-hidden className="absolute inset-0 origin-left bg-live/20 motion-reduce:hidden" style={{ animation: `raven-fill ${pending.total}s linear both` }} />;
}
