import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import type { ActivityKind, TreeStatusSharing } from "@/lib/api";
import {
  ACTIVITY_KINDS,
  ACTIVITY_NAME_MAX,
  ACTIVITY_VERB,
  activityLine,
  activityUnavailable,
  canDetectActivity,
  listRunningApps,
  onActivitySettingsChange,
  readActivitySettings,
  statusClearsLine,
  writeActivitySettings,
  type ActivityApp,
  type ActivitySettings,
  type RunningApp,
} from "@/lib/status";
import { SettingsHint, SettingsPage, SettingsRow, SettingsRows, SettingsSection, SettingsToggleRow } from "./SettingsScaffold";
import { StatusDialog } from "./StatusDialog";
import { revealSettingsItem } from "./settingsSearch";
import type { RavenShellData } from "./state";

/** Settings › Status: your line, the spaces that see it, and what you are using. */
export function StatusSettings({ data }: { data: RavenShellData }) {
  const [editing, setEditing] = useState(false);
  const trees = data.labels.treePlural;
  const tree = data.labels.treeSingular.toLowerCase();
  const status = data.status;
  const line = [status?.emoji, status?.text].filter(Boolean).join(" ");
  const showing = data.presence?.state === "invisible" ? "" : activityLine(status);

  if (!data.statusSupported) {
    return (
      <SettingsPage title="Status" description="A line about what you’re up to, for the people you choose.">
        <SettingsHint>This server doesn’t have statuses yet. They appear here once it is updated.</SettingsHint>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage
      title="Status"
      description="A line about what you’re up to, and, if you turn it on, what you’re using. Your friends see it while you’re online. Nobody sees it while you’re Invisible."
    >
      <SettingsSection title="Your status">
        <SettingsRow
          label={line || "No status"}
          description={line ? statusClearsLine(status?.clearsAt, new Date()) || "Stays until you clear it" : showing ? `Friends see “${showing}”, from what you’re using.` : "Friends see nothing but how you appear."}
          control={
            <div className="flex gap-2">
              {line ? (
                <Button variant="ghost" size="sm" onClick={() => void data.clearStatus().catch(() => undefined)}>
                  Clear
                </Button>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                {line ? "Change…" : "Set a status…"}
              </Button>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        title={`${trees} that see it`}
        description={`Your friends see your status and what you’re using in every ${tree}. Other members of a ${tree} see only what you turn on for that ${tree}. Both start off.`}
      >
        {data.trees.length === 0 ? (
          <SettingsHint>You aren’t in any {trees.toLowerCase()} yet.</SettingsHint>
        ) : (
          <SettingsRows>
            {data.trees.map((item) => {
              const viewer = data.treeDetails[item.id]?.viewer;
              const share = (choice: TreeStatusSharing) => void data.setTreeShareStatus(item.id, choice).catch(() => undefined);
              return (
                <SettingsRow
                  key={item.id}
                  label={item.name}
                  description={viewer ? undefined : "This hasn’t loaded, so your choices can’t be shown."}
                  control={
                    <div className="flex items-center gap-5">
                      <ShareSwitch
                        label="Status"
                        description={`Show your status to ${item.name}`}
                        checked={Boolean(viewer?.shareStatus)}
                        disabled={!viewer}
                        onChange={(shareStatus) => share({ shareStatus })}
                      />
                      <ShareSwitch
                        label="What you’re using"
                        description={`Show what you’re using to ${item.name}`}
                        checked={Boolean(viewer?.shareActivity)}
                        disabled={!viewer}
                        onChange={(shareActivity) => share({ shareActivity })}
                      />
                    </div>
                  }
                />
              );
            })}
          </SettingsRows>
        )}
      </SettingsSection>

      <ActivitySection userId={data.user?.id ?? null} shown={status ?? null} invisible={data.presence?.state === "invisible"} trees={trees.toLowerCase()} />

      <StatusDialog
        open={editing}
        onOpenChange={setEditing}
        data={data}
        onChooseSpaces={() => {
          setEditing(false);
          revealSettingsItem("status", { section: `${trees} that see it` });
        }}
      />
    </SettingsPage>
  );
}

/** One of a space's two choices: a short visible label, and the whole question for screen readers. */
function ShareSwitch({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-small text-muted-foreground">
      {label}
      <Switch aria-label={description} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  );
}

function useActivitySettings(userId: string | null) {
  const [settings, setSettings] = useState<ActivitySettings>(() => readActivitySettings(userId));
  useEffect(() => {
    setSettings(readActivitySettings(userId));
    if (!userId) return;
    return onActivitySettingsChange(userId, setSettings);
  }, [userId]);
  const update = (next: ActivitySettings) => {
    if (!userId) return;
    setSettings(next);
    writeActivitySettings(userId, next);
  };
  return [settings, update] as const;
}

/** True once `value` has held for a few seconds, so what passes in a moment is not mentioned. */
function useLasting(value: boolean) {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    setLasting(false);
    if (!value) return;
    const timer = window.setTimeout(() => setLasting(true), 3_000);
    return () => window.clearTimeout(timer);
  }, [value]);
  return value && lasting;
}

function ActivitySection({
  userId,
  shown,
  invisible,
  trees,
}: {
  userId: string | null;
  shown: { activityKind?: ActivityKind; activityName?: string } | null;
  invisible: boolean;
  trees: string;
}) {
  const [settings, update] = useActivitySettings(userId);
  const unavailable = useActivityUnavailable();
  const detects = canDetectActivity() && !unavailable;
  const showing = activityLine(shown);
  const lingers = useLasting(!settings.enabled && !invisible && Boolean(showing));

  const setApps = (apps: ActivityApp[]) => update({ ...settings, apps });
  const move = (index: number, by: -1 | 1) => {
    const apps = [...settings.apps];
    const [app] = apps.splice(index, 1);
    apps.splice(index + by, 0, app);
    setApps(apps);
  };

  return (
    <SettingsSection
      title="What you’re using"
      description={`Raven can show one of the apps you add here while it is open, like “Playing Chess”. Your friends see it, and so do the members of the ${trees} where you turned on “What you’re using” above. Raven looks at which apps are open on this computer every 15 seconds. That list stays on this computer: only the words and the name you choose for the app are sent, and only while you’re not Invisible.`}
    >
      {unavailable ? (
        <SettingsHint>{unavailable}</SettingsHint>
      ) : !detects ? (
        <SettingsHint>Only the desktop app can see which apps are open.</SettingsHint>
      ) : null}
      <SettingsToggleRow
        label="Share what you’re using"
        description={
          !settings.enabled
            ? lingers
              ? `Off on this computer, but “${showing}” is still showing. It goes away within a few minutes, unless another of your computers shares it.`
              : "Off. Nothing about your apps is sent, and Raven looks at them only when you add one."
            : settings.apps.length === 0
              ? "Add an app below. Until then nothing is shown."
              : invisible
                ? "Paused while you’re Invisible."
                : showing
                  ? `Showing “${showing}”.`
                  : "Nothing is shown right now. When one of your apps is open, it appears here."
        }
        checked={settings.enabled}
        disabled={!detects}
        onChange={(enabled) => update({ ...settings, enabled })}
      />
      {settings.apps.length > 0 ? (
        <SettingsRows>
          {settings.apps.map((app, index) => (
            <ActivityAppRow
              key={app.id}
              app={app}
              first={index === 0}
              last={index === settings.apps.length - 1}
              onChange={(next) => setApps(settings.apps.map((item) => (item.id === app.id ? next : item)))}
              onMove={(by) => move(index, by)}
              onRemove={() => setApps(settings.apps.filter((item) => item.id !== app.id))}
            />
          ))}
        </SettingsRows>
      ) : null}
      {settings.apps.length > 1 ? <SettingsHint>When several are open, the one highest in the list is shown.</SettingsHint> : null}
      {detects ? <AddAppButton added={settings.apps} onAdd={(app) => setApps([...settings.apps, app])} /> : null}
    </SettingsSection>
  );
}

function ActivityAppRow({
  app,
  first,
  last,
  onChange,
  onMove,
  onRemove,
}: {
  app: ActivityApp;
  first: boolean;
  last: boolean;
  onChange: (app: ActivityApp) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(app.name);
  useEffect(() => setName(app.name), [app.name]);
  const commit = () => {
    const trimmed = name.replace(/\s+/g, " ").trim().slice(0, ACTIVITY_NAME_MAX);
    if (!trimmed) setName(app.name);
    else if (trimmed !== app.name) onChange({ ...app, name: trimmed });
  };
  return (
    <div className="flex min-h-12 items-center gap-2 px-4 py-2">
      <Select value={app.kind} onValueChange={(kind) => onChange({ ...app, kind: kind as ActivityKind })}>
        <SelectTrigger className="h-8 w-36 shrink-0" aria-label={`How ${app.name} is shown`}>
          <SelectValue>{ACTIVITY_VERB[app.kind]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {ACTIVITY_KINDS.map((kind) => (
            <SelectItem key={kind} value={kind}>
              {ACTIVITY_VERB[kind]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        value={name}
        maxLength={ACTIVITY_NAME_MAX}
        aria-label={`Name shown for ${app.name}`}
        onChange={(event) => setName(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        }}
        className="h-8 min-w-0 flex-1"
      />
      <div className="flex shrink-0 items-center">
        <Tooltip label="Move up">
          <Button size="icon" variant="ghost" className="h-8 w-8" title="" aria-label={`Move ${app.name} up`} disabled={first} onClick={() => onMove(-1)}>
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
        <Tooltip label="Move down">
          <Button size="icon" variant="ghost" className="h-8 w-8" title="" aria-label={`Move ${app.name} down`} disabled={last} onClick={() => onMove(1)}>
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
        <Tooltip label="Remove">
          <Button size="icon" variant="ghost" className="h-8 w-8" title="" aria-label={`Remove ${app.name}`} onClick={onRemove}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

/** Why the desktop app can't see open apps here, once the app has said. */
function useActivityUnavailable() {
  const [reason, setReason] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void activityUnavailable().then((next) => alive && setReason(next));
    return () => {
      alive = false;
    };
  }, []);
  return reason;
}

/** Lists the apps open now, so the person can add the one they mean. */
function AddAppButton({ added, onAdd }: { added: ActivityApp[]; onAdd: (app: ActivityApp) => void }) {
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState<RunningApp[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setApps(null);
    setFailed(false);
    listRunningApps()
      .then((list) => alive && setApps(list))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [open]);

  const choices = (apps ?? []).filter((app) => !added.some((item) => item.id === app.id));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm">
          <Plus className="h-3.5 w-3.5" />
          Add an app…
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1">
        <p className="px-2.5 pb-1 pt-1.5 text-caption text-muted-foreground">Open apps on this computer. Open the one you want first if it isn’t here.</p>
        {failed ? (
          <p role="alert" className="px-2.5 py-2 text-small text-muted-foreground">
            Couldn’t list the open apps. Try again in a moment.
          </p>
        ) : apps === null ? (
          <p className="flex items-center gap-2 px-2.5 py-2 text-small text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Looking…
          </p>
        ) : choices.length === 0 ? (
          <p className="px-2.5 py-2 text-small text-muted-foreground">{apps.length === 0 ? "No open apps were found." : "Every open app is already in your list."}</p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            {choices.map((app) => (
              <button
                key={app.id}
                type="button"
                onClick={() => {
                  onAdd({ id: app.id, name: app.name.slice(0, ACTIVITY_NAME_MAX), kind: "using" });
                  setOpen(false);
                }}
                className="flex w-full items-center rounded-control px-2.5 py-1.5 text-left text-body transition-colors hover:bg-accent"
              >
                <span className="truncate">{app.name}</span>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
