import { useEffect, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { gainDbToVolumePercent, MAX_VOLUME_PERCENT, volumePercentToGainDb } from "./audioSatellites";

const VOLUME_LIVE_INTERVAL_MS = 60;

/** How loud something is for this listener alone: a person's microphone, or one of their other sources. */
export function VolumeForYou({ gainDb, mutedForMe, onVolume, onMute }: {
  gainDb: number;
  mutedForMe: boolean;
  onVolume: (gainDb: number) => Promise<void>;
  onMute: (muted: boolean) => Promise<void>;
}) {
  const percent = gainDbToVolumePercent(gainDb);
  const [draft, setDraft] = useState(percent);
  const draggingRef = useRef(false);
  const sendRef = useRef<{ timer: number | null; last: number; value: number }>({ timer: null, last: 0, value: percent });

  useEffect(() => {
    if (!draggingRef.current && sendRef.current.timer === null) setDraft(percent);
  }, [percent]);
  useEffect(() => () => {
    if (sendRef.current.timer !== null) window.clearTimeout(sendRef.current.timer);
  }, []);

  const fail = (title: string) => (error: unknown) => {
    toast({ title, description: error instanceof Error ? error.message : typeof error === "string" ? error : undefined, tone: "error" });
  };

  // Live while dragging, throttled like the Mixer's faders, with the last value always sent.
  const send = (value: number) => {
    const pending = sendRef.current;
    pending.value = value;
    if (pending.timer !== null) return;
    const wait = Math.max(0, VOLUME_LIVE_INTERVAL_MS - (Date.now() - pending.last));
    pending.timer = window.setTimeout(() => {
      pending.timer = null;
      pending.last = Date.now();
      void onVolume(volumePercentToGainDb(pending.value)).catch(fail("Couldn’t change the volume"));
    }, wait);
  };

  const release = () => {
    draggingRef.current = false;
  };

  return (
    <div className="space-y-3">
      <label className="block space-y-1.5">
        <span className="flex items-baseline justify-between gap-3 text-caption">
          <span className="text-muted-foreground">Volume for you</span>
          <span className="tabular-nums text-muted-foreground">{draft}%</span>
        </span>
        <input
          className="raven-fader"
          type="range"
          min={0}
          max={MAX_VOLUME_PERCENT}
          step={5}
          value={draft}
          aria-valuetext={`${draft}%`}
          onPointerDown={() => {
            draggingRef.current = true;
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onBlur={release}
          onChange={(event) => {
            const next = Number(event.target.value);
            setDraft(next);
            send(next);
          }}
        />
      </label>
      <div className="flex items-center justify-between gap-3">
        <span className="text-caption text-subtle">Only you hear this.</span>
        <Button
          variant="secondary"
          size="xs"
          onClick={() => void onMute(!mutedForMe).catch(fail(mutedForMe ? "Couldn’t unmute it" : "Couldn’t mute it"))}
        >
          {mutedForMe ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          {mutedForMe ? "Unmute for me" : "Mute for me"}
        </Button>
      </div>
    </div>
  );
}
