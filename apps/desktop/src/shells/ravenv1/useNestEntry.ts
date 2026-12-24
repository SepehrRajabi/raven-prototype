import { useCallback, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import {
  NestEntryCancelled,
  NestEntryFailure,
  runNestEntry,
  type NestEntryPending,
  type NestEntryResult,
  type NestEntryRun,
} from "./nestEntry";

export interface NestEntryMediaOptions {
  muted?: boolean;
  /** Stop between the native connections and opening media until the entry controller releases it. */
  waitToOpen?: (withVideo: boolean) => Promise<void>;
}

export interface NestEntryController {
  pending: NestEntryPending | null;
  enteringNestId: string | null;
  requestedNestId: string | null;
  /** The last failed attempt, cleared when another entry starts. */
  failure: NestEntryFailure | null;
  enter: (nestId: string, options?: { muted?: boolean }) => Promise<NestEntryResult>;
  cancel: () => void;
}

export function useNestEntry(
  joinNest: (nestId: string) => Promise<"joined" | "waiting">,
  joinMediaSession: (nestId: string, options?: NestEntryMediaOptions) => Promise<void>,
  cancelMediaJoin: () => void,
  heldEntryCapability?: unknown,
): NestEntryController {
  const [pending, setPending] = useState<NestEntryPending | null>(null);
  const [enteringNestId, setEnteringNestId] = useState<string | null>(null);
  const [requestedNestId, setRequestedNestId] = useState<string | null>(null);
  const [failure, setFailure] = useState<NestEntryFailure | null>(null);
  const runRef = useRef<NestEntryRun | null>(null);

  const cancel = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    run.cancelled = true;
    run.wake?.();
    cancelMediaJoin();
  }, [cancelMediaJoin]);

  const enter = useCallback(async (nestId: string, options?: { muted?: boolean }): Promise<NestEntryResult> => {
    if (runRef.current) return "cancelled";
    const run: NestEntryRun = { cancelled: false, wake: null };
    runRef.current = run;
    setEnteringNestId(nestId);
    setFailure(null);
    let media: Promise<void> | null = null;
    let releaseMedia: (() => void) | undefined;
    let withVideo = true;
    try {
      const held = heldEntryCapability === true || (await api.serverProperties().catch((error) => {
        throw new NestEntryFailure(nestId, "capabilities", false, error);
      })).properties.heldNestEntry === true;
      if (run.cancelled) return "cancelled";
      const attempt = () => runNestEntry(
        {
          joinNest,
          connect: (id) => {
            if (!held) return joinMediaSession(id, options);
            return new Promise<void>((resolve, reject) => {
              media = joinMediaSession(id, {
                ...options,
                waitToOpen: (video) => new Promise<void>((release) => {
                  withVideo = video;
                  releaseMedia = release;
                  resolve();
                }),
              });
              void media.catch(reject);
            });
          },
          announce: (id) => api.announceNestEntry(id, held, withVideo),
          withdraw: async (id) => {
            if (held) cancelMediaJoin();
            releaseMedia?.();
            await Promise.allSettled([api.cancelNestEntry(id, held), media]);
          },
          open: async () => {
            if (!held) return;
            if (run.cancelled) throw new NestEntryCancelled();
            releaseMedia?.();
            await media;
          },
          now: () => Date.now(),
          sleep: (ms, onWake) =>
            new Promise<void>((resolve) => {
              const timer = window.setTimeout(resolve, ms);
              onWake(() => {
                window.clearTimeout(timer);
                resolve();
              });
            }),
        },
        nestId,
        run,
        setPending,
        !held,
      );
      const result = await attempt().catch((error) => {
        // Somebody walked in between the check that the room was empty and opening the call,
        // so the server wants them told first. Going through it once more does that.
        if (run.cancelled || !(error instanceof NestEntryFailure) || error.stage !== "open" || !(error.cause instanceof ApiError) || error.cause.status !== 409) throw error;
        return attempt();
      });
      setRequestedNestId((current) => (result === "waiting" ? nestId : current === nestId ? null : current));
      return result;
    } catch (error) {
      if (run.cancelled) return "cancelled";
      if (error instanceof NestEntryFailure) setFailure(error);
      throw error;
    } finally {
      runRef.current = null;
      setPending(null);
      setEnteringNestId(null);
    }
  }, [cancelMediaJoin, heldEntryCapability, joinMediaSession, joinNest]);

  return { pending, enteringNestId, requestedNestId, failure, enter, cancel };
}
