import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ArrowDownToLine, Bell, ChevronLeft, ChevronRight, Copy, Minus, Settings, Square, X } from "lucide-react";
import type { RavenShellData, RavenView } from "./state";
import { PendingList } from "./Inbox";
import { SidebarGoTo } from "./SidebarGoTo";
import type { ChatStore } from "@/lib/chat/store";
import type { NestEntryController } from "./useNestEntry";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { UpdaterSnapshot } from "@/lib/updater";

export function TopBar({
  data,
  view,
  media,
  entry,
  chat,
  onNavigate,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  update,
}: {
  data: RavenShellData;
  /** What is on screen and the call, which Go to needs to open a room or join it. */
  view: RavenView;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  chat: ChatStore | null;
  onNavigate: (view: RavenView) => void;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  update: UpdaterSnapshot | null;
}) {
  const trafficLightInset = useTrafficLightInset();
  return (
    <>
      <header
        className={cn(
          "raven-window-drag flex h-10 shrink-0 items-center justify-between gap-3 bg-background text-foreground",
          trafficLightInset ? "pl-[78px]" : "pl-2",
          nativeWindowControls && "pr-2",
        )}
        onMouseDown={handleCaptionMouseDown}
      >
        <div className="flex items-center gap-0.5">
          <CaptionIconButton label="Back" disabled={!canGoBack} onClick={onBack}>
            <ChevronLeft className="h-4 w-4" />
          </CaptionIconButton>
          <CaptionIconButton label="Forward" disabled={!canGoForward} onClick={onForward}>
            <ChevronRight className="h-4 w-4" />
          </CaptionIconButton>
        </div>

        <div className="flex items-center justify-end">
          <UpdateNotice update={update} onOpen={() => onNavigate({ kind: "settings", section: "updates" })} />
          <Tooltip label="Settings" side="bottom">
            <button
              type="button"
              aria-label="Settings"
              onClick={() => onNavigate({ kind: "settings" })}
              className="raven-no-drag mr-1 flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <Settings className="h-4 w-4" />
            </button>
          </Tooltip>
          <ReachingYouButton data={data} onNavigate={onNavigate} />
          <WindowCaptionControls />
        </div>
      </header>
      {/* Outside the header: a press inside the dialog must not reach the window-drag handler. */}
      <SidebarGoTo data={data} media={media} entry={entry} chat={chat} view={view} onNavigate={onNavigate} />
    </>
  );
}

export function BareTopBar({ title = "Raven" }: { title?: string }) {
  const trafficLightInset = useTrafficLightInset();
  return (
    <header
      className={cn("raven-window-drag flex h-10 shrink-0 items-center bg-background text-foreground", trafficLightInset ? "pl-[78px]" : "pl-3")}
      onMouseDown={handleCaptionMouseDown}
    >
      <div className="min-w-0 truncate text-small font-medium text-muted-foreground">{title}</div>
      <div className="min-w-0 flex-1" />
      <WindowCaptionControls />
    </header>
  );
}

function ReachingYouButton({ data, onNavigate }: { data: RavenShellData; onNavigate: (view: RavenView) => void }) {
  const [open, setOpen] = useState(false);
  const count = data.pending.length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip label={count ? `${count} reaching you` : "Reaching you"} side="bottom">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={count ? `${count} reaching you` : "Reaching you"}
            className={cn(
              "raven-no-drag relative mr-1 flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
              open && "bg-secondary text-foreground",
            )}
          >
            <Bell className="h-4 w-4" />
            {count > 0 ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-foreground" /> : null}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="raven-no-drag w-[380px] p-2">
        <div className="px-2 pb-1.5 pt-1 text-small font-medium">Reaching you</div>
        {count > 0 ? (
          <PendingList data={data} onNavigate={onNavigate} onAfterAction={() => setOpen(false)} surface="popover" />
        ) : (
          <p className="px-2 pb-2 text-small text-muted-foreground">Nobody is waiting on you.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Shown only while a newer version is waiting. It opens Settings, where the user acts. */
function UpdateNotice({ update, onOpen }: { update: UpdaterSnapshot | null; onOpen: () => void }) {
  if (!update?.available || !["available", "downloading", "ready"].includes(update.phase)) return null;
  const label = update.phase === "ready" ? "Restart to update" : "Update available";
  return (
    <Tooltip label={`Raven ${update.available.version}`} side="bottom">
      <button
        type="button"
        onClick={onOpen}
        className="raven-no-drag mr-1 flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2 text-caption text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <ArrowDownToLine className="h-3.5 w-3.5" />
        {label}
      </button>
    </Tooltip>
  );
}

function CaptionIconButton({
  children,
  label,
  disabled,
  onClick,
}: {
  children: ReactNode;
  label: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="raven-no-drag flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
    >
      {children}
    </button>
  );
}

/**
 * Whether the top bar leaves room on the left for macOS's own window buttons. They sit
 * there in a window (tauri.macos.conf.json) and hide in full screen until the pointer
 * reaches the top of the screen, when macOS slides its title bar over the top bar.
 */
function useTrafficLightInset(): boolean {
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => {
    if (!nativeWindowControls) return;
    const appWindow = currentTauriWindow();
    if (!appWindow) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    const refresh = () => {
      void appWindow
        .isFullscreen()
        .then((next) => {
          if (active) setFullScreen(next);
        })
        .catch(() => undefined);
    };
    refresh();
    appWindow
      .onResized(refresh)
      .then((next) => {
        if (active) unlisten = next;
        else next();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  return nativeWindowControls && !fullScreen;
}

/** Minimize, maximize and close, drawn by Raven where the system draws none (not macOS). */
function WindowCaptionControls() {
  if (nativeWindowControls) return null;
  return <DrawnCaptionControls />;
}

function DrawnCaptionControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = currentTauriWindow();
    if (!appWindow) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    const refresh = () => {
      void (maximizeIsFullScreen ? appWindow.isFullscreen() : appWindow.isMaximized())
        .then((nextMaximized) => {
          if (active) setMaximized(nextMaximized);
        })
        .catch(() => undefined);
    };

    refresh();
    appWindow
      .onResized(refresh)
      .then((nextUnlisten) => {
        unlisten = nextUnlisten;
      })
      .catch(() => undefined);

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const minimize = () => {
    void currentTauriWindow()?.minimize();
  };
  const toggleMaximize = () => {
    const appWindow = currentTauriWindow();
    if (!appWindow) return;
    void toggleWindowMaximize(appWindow).then(setMaximized).catch(() => undefined);
  };
  const close = () => {
    void currentTauriWindow()?.close();
  };

  return (
    <div className="raven-no-drag flex h-10 shrink-0 items-stretch" aria-label="Window controls">
      <CaptionButton label="Minimize" glyph={0xe921} icon={Minus} onClick={minimize} />
      <CaptionButton
        label={maximized ? "Restore" : "Maximize"}
        glyph={maximized ? 0xe923 : 0xe922}
        icon={maximized ? Copy : Square}
        onClick={toggleMaximize}
      />
      <CaptionButton label="Close" glyph={0xe8bb} icon={X} danger onClick={close} />
    </div>
  );
}

// Windows draws the caption glyphs from its own icon font, like native windows do. Other
// platforms have no such font, so they get the same shapes as drawn icons.
const hasSegoeCaptionFont = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

function CaptionButton({
  label,
  glyph,
  icon: Icon,
  danger,
  onClick,
}: {
  label: string;
  glyph: number;
  icon: typeof X;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex h-10 w-[46px] cursor-default items-center justify-center text-[10px] text-muted-foreground transition-colors",
        // The close colour is the Windows caption convention, not a palette token.
        danger ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-secondary hover:text-foreground",
      )}
    >
      {hasSegoeCaptionFont ? (
        <span
          aria-hidden
          className="leading-none"
          style={{ fontFamily: "\"Segoe Fluent Icons\", \"Segoe MDL2 Assets\", \"Segoe UI Symbol\", sans-serif" }}
        >
          {String.fromCharCode(glyph)}
        </span>
      ) : (
        <Icon aria-hidden className="size-3.5" strokeWidth={1.25} />
      )}
    </button>
  );
}

function handleCaptionMouseDown(event: MouseEvent<HTMLElement>) {
  if (event.button !== 0) return;
  const target = event.target;
  if (!(target instanceof HTMLElement) || isInteractiveCaptionTarget(target)) return;
  const appWindow = currentTauriWindow();
  if (!appWindow) return;
  if (event.detail >= 2) {
    event.preventDefault();
    void toggleWindowMaximize(appWindow).catch(() => undefined);
    return;
  }
  void appWindow.startDragging();
}

const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/i.test(navigator.userAgent);

// On macOS a maximized ("zoomed") window still sits under the menu bar; only full screen
// takes the whole display, so there the maximize button means full screen.
const maximizeIsFullScreen = isMac;

// macOS draws the real red, yellow and green buttons over the top bar's left end
// (titleBarStyle "Overlay" in tauri.macos.conf.json). They keep working in full screen,
// where macOS shows them in the title bar it slides down from the top of the screen.
const nativeWindowControls = isMac;

/** Maximizes or restores the window (full screen on macOS); resolves to the new state. */
async function toggleWindowMaximize(appWindow: ReturnType<typeof getCurrentWindow>): Promise<boolean> {
  if (maximizeIsFullScreen) {
    const next = !(await appWindow.isFullscreen());
    await appWindow.setFullscreen(next);
    return next;
  }
  await appWindow.toggleMaximize();
  return appWindow.isMaximized();
}

function currentTauriWindow(): ReturnType<typeof getCurrentWindow> | null {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

function isInteractiveCaptionTarget(target: HTMLElement) {
  return Boolean(
    target.closest(
      [
        "button",
        "input",
        "textarea",
        "select",
        "a",
        "[role='button']",
        "[role='menu']",
        "[role='menuitem']",
        "[role='listbox']",
        "[role='option']",
        "[data-radix-popper-content-wrapper]",
        ".raven-no-drag",
      ].join(","),
    ),
  );
}
