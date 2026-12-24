import { MonitorPause, MonitorUp, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { WatcherStack } from "../WatcherStack";
import type { StageTile } from "./stageTypes";

/** One line above the dock about a picture: what it is, and the one or two things to do with it. */
function Prompt({ icon, text, detail, children }: { icon: React.ReactNode; text: string; detail?: string; children: React.ReactNode }) {
  return (
    <div role="status" className="flex h-11 min-w-0 max-w-full animate-pop-in items-center gap-2.5 rounded-card bg-secondary pl-3.5 pr-1.5 text-small">
      <span className="shrink-0 text-muted-foreground [&>svg]:h-4 [&>svg]:w-4" aria-hidden>{icon}</span>
      <span className="min-w-0">
        <span className="block truncate"><bdi>{text}</bdi></span>
        {detail ? <span className="block truncate text-caption text-muted-foreground">{detail}</span> : null}
      </span>
      {children}
    </div>
  );
}

const icon = (share: StageTile) => (share.sharePaused ? <MonitorPause /> : <MonitorUp />);

/** What is shared, and Watch. Nothing is downloaded until you choose it. */
export function SharePrompts({ shares, onStage, inWindow, onWatch, onStopWatching, onPreview, onStopSharing, onShow, onBringBack, onCloseCamera, className }: {
  shares: readonly StageTile[];
  /** The share or camera that has the stage. */
  onStage: StageTile | null;
  inWindow: (share: StageTile) => boolean;
  onWatch: (share: StageTile) => void;
  onStopWatching: (share: StageTile) => void;
  onPreview: (on: boolean) => void;
  onStopSharing?: () => void;
  /** Give the stage back to a share you already watch. */
  onShow: (share: StageTile) => void;
  onBringBack: (share: StageTile) => void;
  onCloseCamera: () => void;
  className?: string;
}) {
  const own = shares.find((share) => share.isLocal);
  const others = shares.filter((share) => !share.isLocal);
  const watching = onStage?.source === "screenshare" && !onStage.isLocal ? onStage : null;
  // While you watch one, the others are switched to from the row of faces.
  const listed = others.filter((share) => share.receiving || !watching);
  if (!own && !listed.length && onStage?.source !== "camera") return null;
  return (
    <div className={cn("flex min-w-0 flex-wrap justify-center gap-2", className)} aria-label="Shared screens" role="group">
      {onStage?.source === "camera" ? (
        <Prompt icon={<Video />} text={onStage.isLocal ? "Your camera" : `${onStage.displayName}’s camera`}>
          <Button variant="ghost" size="sm" onClick={onCloseCamera}>Close</Button>
        </Prompt>
      ) : null}
      {listed.map((share) => {
        const name = share.displayName;
        const paused = share.sharePaused ? "Paused: they minimized the app." : undefined;
        if (!share.receiving) {
          return (
            <Prompt key={share.key} icon={icon(share)} text={`${name} is sharing a screen`} detail={paused}>
              <WatcherStack watchers={share.shareWatchers} />
              <Tooltip label="Others here will see you’re watching" side="top">
                <Button size="sm" aria-label={`Watch ${name}’s screen`} onClick={() => onWatch(share)}>Watch</Button>
              </Tooltip>
            </Prompt>
          );
        }
        const window = inWindow(share);
        return (
          <Prompt key={share.key} icon={icon(share)} text={`${name}’s screen`} detail={window ? "In picture in picture" : paused}>
            <WatcherStack watchers={share.shareWatchers} />
            {window ? <Button variant="ghost" size="sm" onClick={() => onBringBack(share)}>Bring back</Button> : share !== onStage ? <Button variant="ghost" size="sm" onClick={() => onShow(share)}>Show</Button> : null}
            <Button variant="ghost" size="sm" aria-label={`Stop watching ${name}’s screen`} onClick={() => onStopWatching(share)}>Stop watching</Button>
          </Prompt>
        );
      })}
      {own ? (
        <Prompt icon={icon(own)} text={own.sharePaused ? "Sharing is paused" : "You’re sharing your screen"} detail={own.sharePaused ? `People see the last picture until you restore ${own.shareAppName || "the app"}.` : undefined}>
          <WatcherStack watchers={own.shareWatchers} />
          <Button variant="ghost" size="sm" aria-label={own.receiving ? "Hide the preview of your screen" : "Preview your screen"} onClick={() => onPreview(!own.receiving)}>{own.receiving ? "Hide preview" : "Preview"}</Button>
          {onStopSharing ? <Button variant="ghost" size="sm" className="text-foreground" aria-label="Stop sharing your screen" onClick={onStopSharing}>Stop sharing</Button> : null}
        </Prompt>
      ) : null}
    </div>
  );
}
