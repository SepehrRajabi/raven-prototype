import { useCallback, useEffect, useState } from "react";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { describePart, reportText, runSystemCheck, setSoftwareDrawing, type PartReport, type SystemCheck } from "@/lib/systemCheck";
import { SettingsHint, SettingsRows, SettingsSection, SettingsToggleRow } from "@/shells/ravenv1/SettingsScaffold";

const copy = (text: string, done: string) =>
  void navigator.clipboard.writeText(text).then(() => toast({ title: done }), () => toast({ title: "Couldn’t copy it.", tone: "error" }));

/** Settings › System check. Looks when it opens and when asked, never in the background. */
export function SystemCheckSettingsPanel({ version }: { version: string }) {
  const [check, setCheck] = useState<SystemCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  const run = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      setCheck(await runSystemCheck());
    } catch (err) {
      setError(`The check couldn’t run: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setChecking(false);
    }
  }, []);
  useEffect(() => void run(), [run]);

  const reports = check?.parts.map((part) => describePart(part, check)) ?? [];
  const failing = reports.filter((report) => !report.works).length;

  return (
    <>
      <SettingsSection
        title={!check ? "Checking…" : failing === 0 ? "Everything works" : failing === 1 ? "1 part needs attention" : `${failing} parts need attention`}
        anchor="System check"
      >
        {error ? <div role="alert" className="rounded-card bg-destructive/10 px-3.5 py-3 text-small">{error}</div> : null}
        {reports.length ? (
          <SettingsRows>
            {reports.map((report) => <PartRow key={report.part} report={report} />)}
          </SettingsRows>
        ) : null}
        <div className="flex gap-2">
          <Button variant="secondary" disabled={checking} onClick={() => void run()}>
            <RefreshCw className="h-4 w-4" />
            {checking ? "Checking…" : "Check again"}
          </Button>
          {check ? <Button variant="ghost" onClick={() => copy(reportText(check, version), "Report copied.")}>Copy report</Button> : null}
        </div>
        <SettingsHint>Nothing here is sent anywhere. The report names parts of your system, not you or your server.</SettingsHint>
      </SettingsSection>
      {check && check.softwareDrawing !== null ? (
        <SettingsSection title="Drawing">
          <SettingsToggleRow
            label="Software drawing"
            description="Draws Raven without the graphics card. For when the window stays empty or flickers; it uses more of the processor. Takes effect when Raven starts next."
            checked={check.softwareDrawing}
            onChange={(on) => {
              const before = check;
              setCheck({ ...check, softwareDrawing: on });
              void setSoftwareDrawing(on).catch((err) => {
                setCheck(before);
                toast({ title: "Couldn’t save it.", description: String(err), tone: "error" });
              });
            }}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

function PartRow({ report }: { report: PartReport }) {
  return (
    <div data-settings-item={report.label} className="px-4 py-2.5">
      <div className="flex min-h-7 items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-body">{report.label}</div>
          <div className="mt-0.5 text-caption text-muted-foreground">{report.purpose}</div>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-small text-muted-foreground">
          {report.works ? <Check className="h-4 w-4" aria-hidden /> : <TriangleAlert className="h-4 w-4 text-warning" aria-hidden />}
          <span className="select-text">{report.state}</span>
        </span>
      </div>
      {report.works ? null : (
        <div className="mt-2 space-y-2 text-small">
          <p>{report.problem}</p>
          <p className="text-muted-foreground">{report.fix}</p>
          {report.install ? (
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 select-text break-words rounded-control bg-background px-3 py-2 font-mono">{report.install}</code>
              <Button variant="secondary" aria-label={`Copy the command for ${report.label}`} onClick={() => copy(report.install ?? "", "Command copied.")}>Copy</Button>
            </div>
          ) : null}
          {report.detail ? (
            <pre className="max-h-32 select-text overflow-auto whitespace-pre-wrap break-words font-mono text-caption text-muted-foreground">{report.detail}</pre>
          ) : null}
        </div>
      )}
    </div>
  );
}
