/** How long an ordinary request may take. Long enough for a slow link, not for ever. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** Pauses before asking again for something that is safe to ask for twice. */
export const RETRY_DELAYS_MS = [500, 1500];

/** The server did not answer in time. To the callers it is a connection problem, like a failed fetch. */
export class RequestTimeoutError extends Error {
  constructor() {
    super("The server took too long to answer. Check your connection and try again.");
    this.name = "RequestTimeoutError";
  }
}

/**
 * A signal that ends the request after `timeoutMs`, or when the caller's own signal does.
 * Written out rather than with `AbortSignal.any`, which older WebKit builds lack.
 */
export function timeoutSignal(timeoutMs: number, caller?: AbortSignal | null) {
  const controller = new AbortController();
  let timedOut = false;
  const forward = () => controller.abort(caller?.reason);
  if (caller?.aborted) forward();
  caller?.addEventListener("abort", forward, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    done: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", forward);
    },
  };
}

/** Whether a request failed on the way, so asking again may work. An answer, even "no", is not that. */
export function isTransientFailure(error: unknown) {
  if (error instanceof RequestTimeoutError || error instanceof TypeError) return true;
  const status = (error as { status?: unknown } | null)?.status;
  return status === 502 || status === 503 || status === 504;
}

/** Runs a request that is safe to repeat, trying again when the connection let it down. */
export async function retryTransient<T>(
  request: () => Promise<T>,
  options: { delays?: readonly number[]; cancelled?: () => boolean; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const { delays = RETRY_DELAYS_MS, cancelled = () => false, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = options;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await request();
    } catch (error) {
      if (attempt >= delays.length || !isTransientFailure(error) || cancelled()) throw error;
      await sleep(delays[attempt]);
      if (cancelled()) throw error;
    }
  }
}
