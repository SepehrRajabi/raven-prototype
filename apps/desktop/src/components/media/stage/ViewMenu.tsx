import type { ReactNode } from "react";
import { LayoutPanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { focusPanelOnOpen } from "@/lib/focusHandoff";
import { cn } from "@/lib/utils";
import type { CallView } from "./layouts";

const dots = (points: [number, number, number][]) => points.map(([x, y, r]) => <circle key={`${x} ${y}`} cx={x} cy={y} r={r} />);

const VIEWS: { id: CallView; name: string; about: string; sketch: ReactNode }[] = [
  { id: "drops", name: "Drops", about: "Faces rest together. A voice lights one up.", sketch: dots([[22, 16, 7.5], [40, 21, 9.5], [24, 32, 6], [54, 12, 5]]) },
  { id: "table", name: "Table", about: "Everyone keeps a seat. You sit nearest.", sketch: <><ellipse cx="36" cy="22" rx="14" ry="6" opacity=".45" />{dots([[36, 7, 4.5], [57, 14, 4.5], [57, 30, 4.5], [36, 37, 4.5], [15, 30, 4.5], [15, 14, 4.5]])}</> },
  { id: "close", name: "Close-up", about: "Whoever speaks, large. Click someone to keep them there.", sketch: <><rect x="9" y="9" width="26" height="26" rx="8" /><rect x="42" y="13" width="20" height="5" rx="2.5" />{dots([[46, 28, 4], [57, 28, 4]])}</> },
  { id: "voices", name: "Voices", about: "Names in your own order. Drag to move them.", sketch: <>{dots([[15, 11, 4], [15, 22, 4], [15, 33, 4]])}{[11, 22, 33].map((y, index) => <rect key={y} x="23" y={y - 2} width={[22, 14, 18][index]} height="4" rx="2" />)}{[[51, 6], [55, 10], [59, 4]].map(([x, h]) => <rect key={x} x={x} y={11 - h / 2} width="2" height={h} rx="1" />)}</> },
];

/** How you see the room. Nobody else's view changes, and nobody is told. */
export function ViewMenu({ view, onChange, watchNewShares, onWatchNewSharesChange, onForgetOrder }: {
  view: CallView;
  onChange: (view: CallView) => void;
  watchNewShares: boolean;
  onWatchNewSharesChange?: (watch: boolean) => void;
  /** Present while you have moved someone in Voices. */
  onForgetOrder?: () => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm">
          <LayoutPanelLeft className="h-4 w-4" />
          <span className="raven-stage-label">View</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[376px] p-1.5" aria-label="How you see the room" onOpenAutoFocus={focusPanelOnOpen}>
        <div
          role="radiogroup"
          aria-label="View"
          className="space-y-0.5"
          onKeyDown={(event) => {
            const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
            if (!by) return;
            event.preventDefault();
            const next = VIEWS[(VIEWS.findIndex((each) => each.id === view) + by + VIEWS.length) % VIEWS.length];
            onChange(next.id);
            event.currentTarget.querySelector<HTMLElement>(`[data-view="${next.id}"]`)?.focus();
          }}
        >
          {VIEWS.map((each) => {
            const chosen = each.id === view;
            return (
              <button
                key={each.id}
                type="button"
                role="radio"
                aria-checked={chosen}
                tabIndex={chosen ? 0 : -1}
                data-view={each.id}
                onClick={() => onChange(each.id)}
                className={cn("flex w-full items-center gap-3 rounded-control p-2 text-left transition-colors focus-visible:-outline-offset-2", chosen ? "bg-accent" : "hover:bg-secondary")}
              >
                <svg viewBox="0 0 72 44" aria-hidden className={cn("h-11 w-[72px] shrink-0 rounded-chip bg-background fill-current", chosen ? "text-foreground" : "text-subtle")}>{each.sketch}</svg>
                <span className="min-w-0">
                  <span className="block text-body font-medium">{each.name}</span>
                  <span className="block text-caption text-muted-foreground">{each.about}</span>
                </span>
              </button>
            );
          })}
        </div>
        {onForgetOrder ? (
          <Button variant="secondary" size="sm" className="mx-2 mt-2" onClick={onForgetOrder}>Undo my order in Voices</Button>
        ) : null}
        <p className="px-2 pb-2 pt-2.5 text-caption text-muted-foreground">Only you see this change. A shared screen always gets the stage, whichever view you pick.</p>
        {onWatchNewSharesChange ? (
          <label className="flex cursor-pointer items-center gap-3 border-t border-border px-2 pb-1.5 pt-3">
            <span className="min-w-0 flex-1">
              <span className="block text-body">Watch new shares automatically</span>
              <span className="block text-caption text-muted-foreground">Start watching a screen as soon as someone shares it.</span>
            </span>
            <Switch checked={watchNewShares} onCheckedChange={onWatchNewSharesChange} aria-label="Watch new shares automatically" />
          </label>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
