import { useEffect, useRef, useState } from "react";
import { Activity, EyeOff, Loader2, Maximize2, Minimize2, MonitorPause, PictureInPicture2, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { VideoPresentationProfile } from "@/lib/video";
import { cn } from "@/lib/utils";
import { StreamInfo } from "../StreamInfo";
import { sharePausedText } from "../stageState";
import { VideoSurface } from "../VideoSurface";
import { fitPicture, type Rect } from "./layouts";
import type { StageTile } from "./stageTypes";

/**
 * The picture that takes the stage: a screen you chose to watch, a preview of your own, or
 * a camera opened large. Its frame is exactly the picture's shape, so there are no bars.
 */
export function SharedScreen({ tile, area, reconnecting, presentationProfile, onClose, onPictureInPicture }: {
  tile: StageTile;
  area: Rect;
  reconnecting: boolean;
  presentationProfile: VideoPresentationProfile;
  /** Stop watching a share, hide your own preview, or put a camera back in its face. */
  onClose: () => void;
  /** Absent for your own screen, which would only film itself. */
  onPictureInPicture?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [aspect, setAspect] = useState(16 / 9);
  const [waiting, setWaiting] = useState(false);
  const [shownStream, setShownStream] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement === rootRef.current) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen?.();
  };

  const isShare = tile.source === "screenshare";
  const label = isShare ? (tile.isLocal ? "Your screen" : `${tile.displayName}’s screen`) : tile.isLocal ? "Your camera" : `${tile.displayName}’s camera`;
  const closeLabel = !isShare ? "Close the large picture" : tile.isLocal ? "Hide the preview" : "Stop watching";
  const playing = Boolean(tile.streamUrl) && tile.receiving;
  const loading = playing && shownStream !== tile.streamUrl && !waiting;
  const paused = isShare && tile.sharePaused ? sharePausedText(tile) : null;
  const canFullscreen = document.fullscreenEnabled;
  const frame = fitPicture(area, aspect);
  const message = playing
    ? loading ? { title: `Loading ${isShare ? "the screen" : "the camera"}…`, detail: "The picture takes a few seconds to arrive", spins: true } : null
    : reconnecting
      ? { title: "Reconnecting…", detail: "", spins: true }
      : tile.mediaError
        ? { title: isShare ? "Screen share stopped working" : "Camera stopped working", detail: tile.mediaError, spins: false }
        : { title: isShare ? "Starting screen share…" : "Starting camera…", detail: "", spins: true };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={label}
      data-screen=""
      className={cn("raven-media-tile group/screen absolute left-0 top-0 animate-fade-in overflow-hidden rounded-card bg-background", fullscreen && "rounded-none")}
      style={{ width: frame.width, height: frame.height, transform: `translate(${frame.x}px, ${frame.y}px)` }}
      onDoubleClick={canFullscreen ? toggleFullscreen : undefined}
    >
      {playing ? (
        <VideoSurface
          src={tile.streamUrl!}
          onFrameSize={(width, height) => setAspect(width / height)}
          onFirstFrame={() => {
            setWaiting(false);
            setShownStream(tile.streamUrl ?? null);
          }}
          onStreamError={() => setWaiting(true)}
          className={cn("absolute inset-0 h-full w-full object-contain transition-[filter] duration-200", paused && "brightness-[0.6]")}
        />
      ) : null}
      {message ? (
        <div role="status" className="pointer-events-none absolute inset-0 flex animate-fade-in items-center justify-center px-5 text-center">
          <div>
            {message.spins ? <Loader2 className="mx-auto mb-3 h-6 w-6 animate-spin text-subtle" /> : null}
            <div className="text-small text-muted-foreground">{message.title}</div>
            {message.detail ? <div className="mt-0.5 text-caption text-subtle">{message.detail}</div> : null}
          </div>
        </div>
      ) : null}
      {playing && (waiting || paused) ? (
        <div className={cn("pointer-events-none absolute inset-0 flex items-center justify-center px-4", waiting && "bg-black/40")}>
          <span role="status" className="inline-flex max-w-full animate-fade-in items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-caption text-white">
            {waiting ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <MonitorPause className="h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0">{waiting ? "Video paused" : paused}</span>
          </span>
        </div>
      ) : null}

      <div
        className={cn(
          "absolute right-2 top-2 flex items-center gap-0.5 rounded-control bg-black/65 p-0.5 opacity-0 backdrop-blur-md transition-opacity focus-within:opacity-100 group-hover/screen:opacity-100",
          infoOpen && "opacity-100",
        )}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <button type="button" aria-label={isShare && !tile.isLocal ? `Stop watching ${label}` : closeLabel} onClick={onClose} className={cn(ACTION, "w-auto gap-1.5 px-2 text-caption font-medium")}>
          {isShare ? <EyeOff /> : <X />}
          {closeLabel}
        </button>
        {onPictureInPicture && playing ? <Action label="Picture in picture" onClick={onPictureInPicture}><PictureInPicture2 /></Action> : null}
        {tile.streamId && playing ? (
          <Popover open={infoOpen} onOpenChange={setInfoOpen}>
            <PopoverTrigger asChild>
              <button type="button" className={ACTION} aria-label="Stream info" title="Stream info"><Activity /></button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72" aria-label={`Stream info for ${label}`}>
              {infoOpen ? <StreamInfo streamId={tile.streamId} source={tile.source} presentationProfile={presentationProfile} /> : null}
            </PopoverContent>
          </Popover>
        ) : null}
        {canFullscreen ? <Action label={fullscreen ? "Exit full screen" : "Full screen"} onClick={toggleFullscreen}>{fullscreen ? <Minimize2 /> : <Maximize2 />}</Action> : null}
      </div>
    </div>
  );
}

const ACTION = "flex h-7 w-7 items-center justify-center rounded-chip text-white/90 transition-colors hover:bg-white/15 hover:text-white [&>svg]:h-4 [&>svg]:w-4";

function Action({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactElement }) {
  return <button type="button" className={ACTION} aria-label={label} title={label} onClick={onClick}>{children}</button>;
}
