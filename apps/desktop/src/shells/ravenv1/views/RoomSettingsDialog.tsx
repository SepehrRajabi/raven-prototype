import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, MonitorUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { api, type NestDoor, type NestOutsideSettings, type TreeDetails } from "@/lib/api";
import { failureText } from "@/lib/chat/errors";
import { existingNestRefs, layoutSections, toEntries, toLayoutRequest } from "@/lib/chat/layout";
import { pinLimits } from "@/lib/chat/pins";
import { textNestsOfTree } from "@/lib/chat/reducer";
import type { ChatStore } from "@/lib/chat/store";
import { treeCan } from "@/lib/permissions";
import { newlyHidden, roomKey, roomTarget, withChange, withRoomLabels, type AccessChange, type RoomRef } from "@/lib/roomAccess";
import {
  bothShow,
  closeRoomSettings,
  deleteWords,
  movedToCategory,
  outsideMask,
  outsideWords,
  peopleInside,
  roomChanges,
  roomParticipants,
  rulesAbout,
  saveRoom,
  showsMore,
  useOpenRoomSettings,
  type RoomValues,
} from "../roomSettings";
import { displayNameFor, type RavenShellData, type RavenView } from "../state";
import { roomCount } from "../sidebarRooms";
import { useHideGuard, useTreeAccess, useTreeRooms } from "../useTreeAccess";
import { useChatState } from "../useChat";
import type { RavenMediaAdapterState } from "../useRavenMediaAdapter";
import { treeVoiceNests } from "../treeLobby";
import { HideRoomsConfirm, RoomAccessDialog, type AccessDraft } from "./RoomAccessDialog";
import { DoorControl } from "./RoomDoor";
import { RoomFace } from "./RoomFace";
import { RoomLabelsDialog } from "./RoomLabelSettings";

const FORM_ID = "room-settings";

interface HostProps {
  data: RavenShellData;
  media: Pick<RavenMediaAdapterState, "activeNestId" | "leaveMediaSession">;
  chat: ChatStore | null;
  view: RavenView;
  onNavigate: (view: RavenView) => void;
}

/** The one place a room's settings are shown, whichever "…" opened them. The shell mounts it. */
export function RoomSettingsHost(props: HostProps) {
  const room = useOpenRoomSettings();
  const chatState = useChatState(props.chat);
  const found = room ? Boolean(room.kind === "voice" ? props.data.getNest(room.id) : chatState?.conversations[room.id]) : false;
  // A room deleted or hidden while its settings are open takes them with it.
  useEffect(() => {
    if (room && !found) closeRoomSettings();
  }, [found, room]);
  if (!room || !found) return null;
  return <RoomSettings key={roomKey(room)} room={room} {...props} />;
}

function RoomSettings({ room, data, media, chat, view, onNavigate }: HostProps & { room: RoomRef }) {
  const chatState = useChatState(chat);
  const nest = room.kind === "voice" ? data.getNest(room.id) : undefined;
  const conversation = room.kind === "text" ? chatState?.conversations[room.id]?.summary : undefined;
  const treeId = nest?.treeId ?? conversation?.treeId ?? undefined;
  const details = treeId ? data.getTreeDetails(treeId) : undefined;
  const noun = data.labels.nestSingular.toLowerCase();
  const spaceNoun = data.labels.treeSingular.toLowerCase();
  const name = nest?.name ?? conversation?.name ?? "";

  useEffect(() => {
    if (treeId) void chat?.loadLayout(treeId).catch(() => undefined);
  }, [chat, treeId]);

  const layout = treeId ? chatState?.layouts[treeId] : undefined;
  const voice = useMemo(() => (details ? treeVoiceNests(details, data.activeNests) : []), [data.activeNests, details]);
  const text = useMemo(() => (chatState && treeId ? textNestsOfTree(chatState, treeId) : []), [chatState, treeId]);
  const sections = useMemo(() => layoutSections(layout, existingNestRefs(text, voice)), [layout, text, voice]);
  const categories = sections.flatMap((section) => (section.category ? [section.category] : []));
  const categoryId = sections.find((section) => section.items.some((item) => item.kind === room.kind && item.id === room.id))?.category?.id ?? "";

  const outsideSupported = Boolean(data.serverProperties.properties.outsideView) && Boolean(nest?.outside);
  const current = nest?.outside;
  const live: RoomValues = {
    name,
    categoryId,
    door: nest?.door ?? "open",
    // What was asked for, when it is still waiting for the room to empty.
    outside: nest?.outsidePending ?? current ?? { names: true, speaking: false, muted: false, camera: false, screen: false },
    membersCanPin: Boolean(conversation?.membersCanPin),
  };
  // Only what was touched is held here, so what others change shows through the rest.
  const [edits, setEdits] = useState<Partial<RoomValues>>({});
  const values: RoomValues = { ...live, ...edits };
  const edit = (patch: Partial<RoomValues>) => setEdits((previous) => ({ ...previous, ...patch }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const ready = values.name.trim() !== "" && !saving;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setError("");
    try {
      await saveRoom(room.kind, roomChanges(live, edits), {
        settings: (patch) => data.updateNestSettings(room.id, patch),
        rename: async (next) => {
          await chat?.rename(room.id, { name: next });
        },
        pin: async (on) => {
          await chat?.setMembersCanPin(room.id, on);
        },
        move: async (next) => {
          if (!chat || !treeId) return;
          const nameOf = (ref: RoomRef) => (ref.kind === "voice" ? voice.find((entry) => entry.id === ref.id)?.name : text.find((entry) => entry.summary.id === ref.id)?.summary.name) ?? "";
          await chat.saveLayout(treeId, toLayoutRequest(movedToCategory(toEntries(sections, nameOf), room, next)));
        },
      });
      closeRoomSettings();
    } catch (failure) {
      setError(failureText(failure, "Couldn’t save that."));
      setSaving(false);
    }
  };

  const mayPin = Boolean(conversation?.canManage) && pinLimits(data.serverProperties.properties) !== null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeRoomSettings();
      }}
      title={`${room.kind === "voice" ? "Voice" : "Text"} ${noun} settings`}
      description={treeId ? details?.tree.name : data.labels.temporaryNest}
      widthClassName="max-w-[520px]"
      footer={
        <>
          <Button variant="ghost" onClick={closeRoomSettings}>Cancel</Button>
          <Button type="submit" form={FORM_ID} disabled={!ready}>{saving ? "Saving…" : "Save"}</Button>
        </>
      }
    >
      <div className="space-y-5">
        <form
          id={FORM_ID}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="block space-y-1.5 text-small text-muted-foreground">
            Name
            <Input value={values.name} onChange={(event) => edit({ name: event.currentTarget.value })} maxLength={80} dir="auto" autoComplete="off" />
          </label>
          {chat && treeId && categories.length ? (
            <div className="space-y-1.5">
              <span className="block text-small text-muted-foreground">Category</span>
              <Select value={values.categoryId || "none"} onValueChange={(next) => edit({ categoryId: next === "none" ? "" : next })}>
                <SelectTrigger aria-label="Category" className="w-full">
                  <SelectValue>
                    <bdi>{categories.find((category) => category.id === values.categoryId)?.name ?? "No category"}</bdi>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="none">No category</SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}><bdi>{category.name}</bdi></SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {room.kind === "voice" ? <DoorControl value={values.door} onChange={(door: NestDoor) => edit({ door })} /> : null}
          {nest && outsideSupported && current ? (
            <SeenFromOutside
              data={data}
              details={details}
              value={values.outside}
              current={current}
              people={roomParticipants(nest, data.getActiveSession(nest.id))}
              count={roomCount(nest, data)}
              onChange={(outside) => edit({ outside })}
            />
          ) : null}
          {mayPin ? (
            <Section title="Messages">
              <SwitchRow title="Members can pin messages" note="Owners and moderators always can." checked={values.membersCanPin} onChange={(membersCanPin) => edit({ membersCanPin })} />
            </Section>
          ) : null}
          {error ? <p role="alert" className="text-small text-destructive">{error}</p> : null}
        </form>
        {details && treeCan(details, "access.manage") ? (
          <WhoCanUseIt room={room} details={details} data={data} chat={chat} spaceNoun={spaceNoun} onNavigate={onNavigate} />
        ) : null}
        <DeleteRoom
          noun={noun}
          voice={room.kind === "voice"}
          onDelete={async () => {
            if (room.kind === "text") await chat?.deleteConversation(room.id);
            else {
              // Someone deleting the room they are in leaves it first, so their microphone
              // and camera stop and the dock does not show a call that no longer exists.
              if (media.activeNestId === room.id) await media.leaveMediaSession();
              await data.deleteNest(room.id);
            }
            closeRoomSettings();
            if ((view.kind === "nest" || view.kind === "waiting" || view.kind === "chat") && view.id === room.id) {
              onNavigate(treeId ? { kind: "tree", id: treeId } : { kind: "home" });
            }
          }}
        />
      </div>
    </Dialog>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="border-t border-border/70 pt-4">
      <h3 className="text-title-sm font-semibold">{title}</h3>
      {note ? <p className="text-small text-muted-foreground">{note}</p> : null}
      <div className="mt-2">{children}</div>
    </section>
  );
}

function SwitchRow({ title, note, checked, disabled, onChange }: { title: string; note?: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-10 items-center gap-3 py-1.5">
      <span className={disabled ? "min-w-0 flex-1 opacity-45" : "min-w-0 flex-1"}>
        <span className="block text-body">{title}</span>
        {note ? <span className="block text-caption text-muted-foreground">{note}</span> : null}
      </span>
      <Switch checked={checked} disabled={disabled} aria-label={title} onCheckedChange={onChange} />
    </label>
  );
}

const OUTSIDE_ROWS: { key: keyof NestOutsideSettings; title: string; note?: string }[] = [
  { key: "names", title: "Who is inside", note: "When off, they see only how many." },
  { key: "speaking", title: "Who is speaking" },
  { key: "muted", title: "Who is muted" },
  { key: "camera", title: "Who has a camera on", note: "Never the picture itself." },
  { key: "screen", title: "Whether a screen is shared", note: "Never the screen itself." },
];

/**
 * The five switches, and what they show: the preview draws faces as a room's outside page
 * does. With nobody inside it borrows members' faces and says that it is an example.
 */
function SeenFromOutside({
  data,
  details,
  value,
  current,
  people,
  count,
  onChange,
}: {
  data: RavenShellData;
  details: TreeDetails | undefined;
  value: NestOutsideSettings;
  /** What outsiders see now. */
  current: NestOutsideSettings;
  people: ReadonlyArray<{ userId: string; displayName: string }>;
  count: number;
  onChange: (value: NestOutsideSettings) => void;
}) {
  const noun = data.labels.nestSingular.toLowerCase();
  const shown = outsideMask(value);
  const waiting = count > 0 && showsMore(shown, current);
  const examples = useMemo(() => {
    const inside = people.map((person) => ({ id: person.userId, name: person.displayName }));
    if (inside.length) return inside.slice(0, 4);
    const members = (details?.members ?? []).filter((member) => member.state === "joined" && member.userId !== data.user?.id).map((member) => ({ id: member.userId, name: displayNameFor(member) }));
    if (members.length) return members.slice(0, 4);
    return data.user ? [{ id: data.user.id, name: data.user.displayName }] : [];
  }, [data.user, details?.members, people]);
  // Which face stands for which switch, so turning one on changes something in view.
  const nth = (index: number) => index % Math.max(examples.length, 1);

  return (
    <Section title="Seen from outside" note={`What members see before they join. People inside can read this in the ${noun}’s menu.`}>
      <figure className="mb-2">
        <div className="flex h-24 items-center justify-center gap-1 overflow-hidden rounded-card bg-background" data-rv="outside-preview">
          {shown.names ? (
            examples.map((person, index) => (
              <RoomFace
                key={person.id}
                id={person.id}
                name={person.name}
                size="sm"
                dim
                speaking={shown.speaking && index === 0}
                muted={shown.muted && index === nth(1)}
                camera={shown.camera && index === nth(2)}
                screen={shown.screen && index === nth(3)}
              />
            ))
          ) : (
            <p className="flex items-center gap-2 text-body text-muted-foreground">
              {peopleInside(count || examples.length)}
              {shown.screen ? (
                <>
                  <MonitorUp className="h-4 w-4" aria-hidden />
                  <span className="sr-only">A screen is being shared</span>
                </>
              ) : null}
            </p>
          )}
        </div>
        <figcaption className="mt-1 text-caption text-muted-foreground">An example of what they see.</figcaption>
      </figure>
      {OUTSIDE_ROWS.map((row) => {
        const off = !value.names && row.key !== "names" && row.key !== "screen";
        return (
          <SwitchRow
            key={row.key}
            title={row.title}
            note={row.note}
            checked={shown[row.key]}
            disabled={off}
            onChange={(checked) => onChange({ ...value, [row.key]: checked })}
          />
        );
      })}
      {waiting ? (
        <p role="status" className="mt-2 rounded-card bg-secondary px-3 py-2 text-small">
          People are inside, so showing more starts once the {noun} is empty. Until then, people outside see {outsideWords(bothShow(current, shown))}.
        </p>
      ) : null}
    </Section>
  );
}

function LinkRow({ title, note, disabled, onClick }: { title: string; note: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-control px-2 py-1.5 text-left transition-colors hover:bg-accent disabled:hover:bg-transparent">
      <span className="min-w-0 flex-1">
        <span className="block text-body">{title}</span>
        <span className="block truncate text-caption text-muted-foreground"><bdi>{note}</bdi></span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

/** Access rules and labels, for the owner. Both save on their own, as they do in settings. */
function WhoCanUseIt({ room, details, data, chat, spaceNoun, onNavigate }: { room: RoomRef; details: TreeDetails; data: RavenShellData; chat: ChatStore | null; spaceNoun: string; onNavigate: (view: RavenView) => void }) {
  const treeId = details.tree.id;
  const tree = useTreeAccess(treeId);
  const { access, now } = tree;
  const rooms = useTreeRooms(details, data, chat, access);
  const guard = useHideGuard();
  const [draft, setDraft] = useState<AccessDraft | null>(null);
  const [labelling, setLabelling] = useState(false);
  const trigger = useRef<HTMLDivElement>(null);

  const members = useMemo(
    () => details.members.filter((member) => member.state === "joined" && member.role !== "owner").sort((a, b) => displayNameFor(a).localeCompare(displayNameFor(b))),
    [details.members],
  );

  /** Null when the owner stepped back, "" when saved, otherwise why it was not. */
  const save = async (change: AccessChange): Promise<string | null> => {
    if (!access) return null;
    const hidden = newlyHidden(access, { ...access, rules: withChange(access.rules, change) }, rooms.rooms, Date.now());
    if (!(await guard.guard(hidden))) return null;
    return tree.change(() => api.changeTreeAccess(treeId, change));
  };
  const saveLabels = async (add: string[], remove: string[]): Promise<string | null> => {
    if (!access) return null;
    const change = { rooms: [room], add, remove };
    const hidden = newlyHidden(access, { ...access, roomLabels: withRoomLabels(access.roomLabels, change) }, rooms.rooms, Date.now());
    if (!(await guard.guard(hidden))) return null;
    const problem = await tree.change(() => api.changeRoomLabels(treeId, change));
    if (!problem) void chat?.loadLayout(treeId).catch(() => undefined);
    return problem;
  };

  const rules = access ? rulesAbout(room, access.rules, access.roomLabels, now) : 0;
  const own = access?.roomLabels.find((entry) => entry.kind === room.kind && entry.id === room.id)?.labelIds ?? [];
  const labelNames = access ? access.labels.filter((label) => own.includes(label.id)).map((label) => label.name) : [];
  const unknown = tree.loadError ? "Couldn’t load this." : "Loading…";

  return (
    <Section title="Who can use it">
      <div ref={trigger}>
        <LinkRow
          title="Access"
          note={!access ? unknown : rules ? `${rules} ${rules === 1 ? "rule applies" : "rules apply"}` : `Everyone in this ${spaceNoun}`}
          disabled={!access}
          onClick={() => setDraft({ targets: [roomTarget(room)] })}
        />
        <LinkRow title="Labels" note={!access ? unknown : labelNames.join(", ") || "None"} disabled={!access} onClick={() => setLabelling(true)} />
      </div>
      {tree.loadError && !access ? (
        <Button size="xs" variant="secondary" className="mt-1" onClick={() => void tree.reload()}>Try again</Button>
      ) : rules ? (
        <Button
          size="xs"
          variant="ghost"
          className="-ml-2"
          onClick={() => {
            closeRoomSettings();
            onNavigate({ kind: "tree-settings", id: treeId, section: "access" });
          }}
        >
          See the rules in {spaceNoun} settings
        </Button>
      ) : null}
      {draft && access ? (
        <RoomAccessDialog draft={draft} access={access} rooms={rooms} members={members} now={now} onSave={save} onClose={() => setDraft(null)} />
      ) : null}
      {labelling && access ? <RoomLabelsDialog name={rooms.names.room(room) ?? ""} labels={access.labels} own={own} spaceNoun={spaceNoun} onSave={saveLabels} onClose={() => setLabelling(false)} /> : null}
      <HideRoomsConfirm hidden={guard.hidden} names={rooms.names} onAnswer={guard.answer} />
    </Section>
  );
}

/** Deleting says what it does, in place, before it does it. */
function DeleteRoom({ noun, voice, onDelete }: { noun: string; voice: boolean; onDelete: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const ask = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (asked.current) ask.current?.focus();
    asked.current = asking;
  }, [asking]);

  return (
    <section aria-label={`Delete ${noun}`} className="border-t border-border/70 pt-3">
      {asking ? (
        <div role="alertdialog" aria-label={`Delete this ${noun}?`} className="space-y-2">
          <p className="text-small">{deleteWords(noun, voice)}</p>
          {error ? <p role="alert" className="text-small text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button ref={keep} size="sm" variant="secondary" disabled={working} onClick={() => setAsking(false)}>Keep it</Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={working}
              onClick={() => {
                setWorking(true);
                setError("");
                void onDelete().catch((failure) => {
                  setError(failureText(failure, `Couldn’t delete the ${noun}.`));
                  setWorking(false);
                });
              }}
            >
              {working ? "Deleting…" : `Delete ${noun}`}
            </Button>
          </div>
        </div>
      ) : (
        <Button ref={ask} variant="ghost" size="sm" className="-ml-3 text-destructive hover:text-destructive" onClick={() => setAsking(true)}>
          Delete {noun}
        </Button>
      )}
    </section>
  );
}
