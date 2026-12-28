import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { FLATPAK_FIX, describeWebmProblem, onWebmProblem, type WebmProblem } from "@/lib/library/webmPlayback";

const HIDDEN_KEY = "raven.webmProblemHidden";

/** The causes the person asked not to hear about again. A different cause is told anew. */
function isHidden(problem: WebmProblem) {
  try {
    return localStorage.getItem(HIDDEN_KEY) === signature(problem);
  } catch {
    return false;
  }
}

const signature = (problem: WebmProblem) => [problem.cause, ...problem.missing].join(",");

/**
 * Says why GIFs and video stickers don't move, the first time one would have in this run,
 * with the exact cause and how to fix it. Linux only; elsewhere there is never a problem.
 */
export function WebmProblemNotice() {
  const [problem, setProblem] = useState<WebmProblem | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => onWebmProblem((found) => {
    setProblem(found);
    if (isHidden(found)) return;
    toast({
      title: "GIFs and video stickers can’t move",
      description: describeWebmProblem(found),
      persist: true,
      action: { label: "Details", onClick: () => setOpen(true) },
    });
  }), []);

  if (!problem) return null;
  const { install, missing, detail } = problem;
  return (
    <Dialog open={open} onOpenChange={setOpen} title="GIFs and video stickers can’t move" description={describeWebmProblem(problem)}>
      <div className="space-y-4 text-small text-muted-foreground">
        <p>Playing one like this would freeze Raven, so they show a still picture. Everything else works.</p>
        {missing.length ? (
          <div className="space-y-1">
            <div className="font-medium text-foreground">Missing from GStreamer</div>
            <p className="break-words font-mono">{missing.join(", ")}</p>
          </div>
        ) : null}
        {detail ? (
          <div className="space-y-1">
            <div className="font-medium text-foreground">What the loader said</div>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-caption">{detail}</pre>
          </div>
        ) : null}
        <Fix problem={problem} />
        {install ? (
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 select-text break-words rounded-control bg-secondary px-3 py-2 font-mono text-foreground">{install}</code>
            <Button
              variant="secondary"
              onClick={() => void navigator.clipboard.writeText(install).then(() => setCopied(true), () => toast({ title: "Couldn’t copy the command.", tone: "error" }))}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              try {
                localStorage.setItem(HIDDEN_KEY, signature(problem));
              } catch {
                // It is shown again next time.
              }
              setOpen(false);
            }}
          >
            Don’t show again
          </Button>
          <Button onClick={() => setOpen(false)}>Done</Button>
        </div>
      </div>
    </Dialog>
  );
}

function Fix({ problem }: { problem: WebmProblem }) {
  if (problem.cause === "turnedOff") return <p>Start Raven without RAVEN_GSTREAMER to use it.</p>;
  if (problem.flatpak) return <p>{FLATPAK_FIX}</p>;
  if (problem.cause === "incompatible") return <p>Update your system, then restart Raven. If it stays like this, report it with the text above.</p>;
  if (problem.cause === "webview") return <p>Update WebKitGTK and GStreamer, then restart Raven.</p>;
  return problem.install
    ? <p>Install the plugins with this command, then restart Raven.</p>
    : <p>Install GStreamer’s “base” and “good” plugin packages from your distribution, then restart Raven.</p>;
}
