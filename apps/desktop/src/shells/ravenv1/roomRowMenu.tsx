import { Settings } from "lucide-react";
import type { LauncherNest, Nest } from "@/lib/api";
import { canChangeRoom, openRoomSettings, outsideLine } from "./roomSettings";
import type { RowMenuItem } from "./rowChrome";
import type { RavenShellData } from "./state";

/**
 * What a voice room's row menu in the sidebar says beyond the way in: its settings, for
 * whoever may change them, and, for everyone, what people outside see.
 */
export function voiceRowMenu(nest: Nest | LauncherNest, data: RavenShellData): { items: RowMenuItem[]; note: string | null } {
  const mayChange = canChangeRoom(nest, nest.treeId ? data.getTreeDetails(nest.treeId) : undefined, data.user?.id);
  const line = outsideLine(nest, Boolean(data.serverProperties.properties.outsideView), data.labels.nestSingular);
  return {
    items: mayChange ? [settingsItem(data, "voice", nest.id)] : [],
    note: line ? [line.now, line.pending].filter(Boolean).join(" ") : null,
  };
}

export function settingsItem(data: Pick<RavenShellData, "labels">, kind: "voice" | "text", id: string): RowMenuItem {
  return { label: `${data.labels.nestSingular} settings`, icon: <Settings className="text-muted-foreground" />, onSelect: () => openRoomSettings({ kind, id }) };
}
