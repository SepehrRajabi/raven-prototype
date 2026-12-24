# Surfaces

What each part of the window is for, what lives there, and how to add to it. Paths are
relative to `apps/desktop/src`.

Contents: [What a view receives](#what-a-view-receives) · [Navigation](#navigation) ·
[The surfaces](#the-surfaces) · [Recipes](#recipes)

## What a view receives

| Prop | Type | What it is |
|---|---|---|
| `data` | `RavenShellData` (`state.ts`) | Server state and actions: `user`, `preferences`, `labels`, `trees`, `treeDetails`, `activeNests` (with `currentParticipants`), `people`, `pending`, friends and requests, plus actions such as `createTree`, `knockUser`, `updatePreferences`. |
| `media` | `RavenMediaAdapterState` | The call and the devices: `phase`, `activeNestId`, `localMicEnabled`, `localCameraEnabled`, `screenSharing`, `localDeafened`, device lists, `toggleMic`, `leaveMediaSession`, `lastError`, `speakingActivity`. |
| `entry` | `NestEntryController` | Joining: `enter(nestId)`, `cancel()`, `pending.phase` (`connecting` or `counting`), `pending.secondsLeft`, `enteringNestId`, `requestedNestId`, and `failure` with its stage and whether people were told. |
| `onNavigate`, `onBack` | functions | Go to a view; leave this view (history back, or Home). |

Things to know about `data` actions:

- They reject on failure **and** set `data.error`, which the shell shows as a toast. So
  at the call site write `void data.knockUser(id).catch(() => undefined)`; do not render
  your own error for them unless the form needs it inline.
- `data.busy` is true during any action or refresh. Do not disable unrelated controls
  with it: the old UI did and the whole app flickered. Track your own `working` state
  for the one button that was pressed.
- `data.labels` holds the user's nouns (`treeSingular`, `nestPlural`, `temporaryNest`…).

`media.phase` is `idle`, `joining`, `connected`, `leaving` or `error`. "In a call" is
`phase === "connected" && activeNestId`. `activeNestId` is only set once connected;
while joining, ask `entry.enteringNestId`.

`media.localCameraEnabled` and `media.screenSharing` mean the user has chosen them.
`media.cameraStatus` and `media.screenShareStatus` say how far that has got; only
`"live"` means other people can see it. Outside a call a chosen source is always
`"ready"`: the engine does not open the camera or capture the screen until a call
exists.

## Navigation

`RavenView` in `state.ts` is the whole router:

```
home · tree{id} · tree-preview{result} · tree-settings{id, section?} · user{id} ·
waiting{id} · nest{id} · chat{id} · messages · mixer · licences · settings{section?}
```

`RavenShellV1` keeps a history stack. `navigate(view)` pushes; navigating to the same
view with a different `section` replaces the entry (so settings categories do not fill
the back stack). `leaveView()` goes back, or Home when there is nowhere to go back to;
it is what "Not now", "Done" and "Back" call. `MainView` in `views/index.tsx` maps a
view to a component. `waiting` and `nest` both render `NestView`.

While the view is `settings` or `tree-settings`, the shell renders that view's nav in
the sidebar's place.

## The surfaces

Each has a question it must answer, taken from the design manifesto. If something you
want to add does not help answer it, it belongs somewhere else.

### Title bar — `shells/ravenv1/TopBar.tsx`
Back and forward, a Settings gear, the "Reaching you" bell (tooltip and label "Reaching
you", or "N reaching you"; its panel, Home and the sidebar use the same name), window
controls, and the update notice while a newer version waits. It also mounts Go to
(`SidebarGoTo`), outside the header so a press in the dialog never drags the window.
Deliberately absent: a search field (it is Go to, at the top of the sidebar), the user's
identity (it is in the dock), a refresh button (state arrives by events).

### Sidebar — `shells/ravenv1/Sidebar.tsx`
*Who is active, which spaces are alive, where can I join quickly?*

**Top, which never moves.** The server's picture (Home), **Go to** with its shortcut, and
collapse. Under them the two tabs, **Spaces | People** (`SidebarTabs`; nouns from
`data.labels`). Everything below belongs to the open tab. The tab is remembered per device
and changes only when the person changes it. Each tab takes half whatever it carries, so
nothing moves when a message arrives. The closed tab says what waits in it: up to two
faces, then `+N`, on People (friend requests, knocks and unread messages; their names in
the tooltip); on Spaces, a count of rooms with new messages. Screen readers get the same
in words (`peopleTabWords`, `spacesTabWords`).

**Spaces** (`SidebarSpaces`): by place; no people are listed.
- **Live**: every room with someone in it that you are told of (`SidebarLive`), yours
  first. Two lines: the room, then its space. Up to three faces; a room that sends no names
  shows its count.
- Each space, with its rooms in the owner's order (`SidebarTreeNests`, `spaceRooms`).
  Rooms with nothing going on fold onto the space's own row ("7 quiet"); a room that is
  live, unread, open, has an event, or has you in it stays out. Which spaces are unfolded is
  remembered in `raven.sidebar.openSpaces`.
- Temporary rooms that are empty, then "New space".

**People** (`SidebarPeople`, `peopleSections` in `friendsAndGroups.ts`): by person; no list
of rooms.
- "Reaching you" (`PendingList compact`), only when there are entries. Saved messages
  and Raven's messages come after Groups: they are not somebody waiting.
- **New**: anyone with unread messages, with the last message. A chat opened from here
  stays until you leave it (`nextHeld`), so it does not move from under the pointer.
- **In a room**: the room's name in `live`, Join on hover and keyboard focus.
- **Around** (status words only when there is something to say), **Groups**, **Away**.
- "Add a friend…" opens Go to; "New group…" for accounts allowed to make groups.

**Rows** (`SidebarRow`). The whole row opens; only its buttons do anything else, so
clicking a name only looks. Every row starts and ends on the same edges (`.raven-side-scroll`
keeps the scrollbar in an 8px gutter). A voice room's row has Join and a "…" menu (also on
right-click): Join, Open, Open the space.

**Join** (`useRoomJoin`) is one click from any room row, the People list and Go to, always
through `entry.enter`. It opens the room's page first where something needs seeing
(`joinOpensPage` in `threshold.ts`): you must knock, you could only listen, or your camera,
screen or a published sound would go in with you.

**Collapsed** (`SidebarRail`, 60px): expand, Home, Go to, the same two tabs with the same
marks, then live rooms and spaces, or Saved messages, Raven and the people with a dot on
each unread one.

Unread has one rule: a neutral **count** on the conversation's own row (`UnreadCount`, a
light pill), and a plain **dot** where something only points towards it (the rail, the
Windows taskbar icon). Counts stop at "99+". Neither uses `live` or a red.

The phone app still lists people with `SidebarFriendsAndGroups` (`SidebarChat.tsx`).

### Go to — `shells/ravenv1/SidebarGoTo.tsx`
One field for people, rooms, spaces and chats (Ctrl+K, ⌘K on macOS, `/` outside a text
field, or the sidebar's Go to). With nothing typed: who wrote to you, then what you had
open lately, then what is live or unread. Typing matches names, usernames and the names
people use in one space, in Persian or Latin, with or without accents and half-spaces
(`goTo.ts`); the server adds other people (with friend-request actions) and public spaces
from two letters. Arrow keys move, Enter opens, Ctrl+Enter (⌘+Enter) joins a voice room,
Escape empties the field and then closes. Archived conversations are found here.

### Dock — `shells/ravenv1/DeviceDock.tsx`
*My device, my signal, my control.* Present on every view, in or out of a call.
- Left: you. Avatar, name, presence. The menu holds presence, your status (`StatusDialog`:
  a line, an emoji, when it clears, and who sees it), Settings, Sign out.
- Centre: microphone, camera, screen, hearing (`DockControl`). The first, second and
  fourth have a chevron popover: device list, the few switches that matter, a test.
- Right: a "Device problem" chip when `media.lastError` is set, the call chip (returns
  to the nest) and Leave while in a call, the network readout (in a call, at 1100px or
  wider), and the Mixer button (icon alone below 1100px, with the word "Mixer" from 1100px).

The same controls are reused in the fullscreen overlay, so a new dock control appears
there too.

### Home — `views/HomeView.tsx`
*Who is meaningfully reachable right now?* Sections appear only when they have content:
Reaching you, Live now (`LiveNestCard`), Open to talk, Unread, Last visited (the quiet nest
you looked at last), Friend requests you sent. The trees are not listed: the sidebar has
them. With nothing to show it is one calm empty state with two actions; a new account
gets "Get started" instead. No header, no counts, no feed, no recent activity.

### Tree lobby — `views/TreeLobbyView.tsx`
*What is alive in this group right now?* A header with only actions, each shown to those
who may use it: New (voice room, text room, category, announcement, event, person),
Arrange, and a `…` menu (your name here, Space settings; members, roles and leaving are
there). Announcement and Event open the Board section of the space's settings. Then the
picture, name, description and "Private. 10 members, 6 in a room."

The board (`Board.tsx`) shows announcements, what is coming up (pinned events first) and
the house rules side by side, and folds to one line per space (kept in `localStorage`).

Rooms (`TreeNestsSection.tsx`) are listed once each, in the owners' categories and order,
text and voice together, in two columns when each can be 280px. A voice room with people
in it is lit where it stands and shows their faces (`RoomFace.tsx`) with what the room
shows outside; a room that keeps names to itself shows a count, never an empty row of
faces. A row opens the room; Join is its own button (`useRoomJoin`), shown on a quiet row
when the pointer or keyboard is on it. Its `…` (`RoomMenu.tsx`, also on right-click) has
Look in, Join, the room's settings for those who may change it, and, for everyone, what
people outside see. "Arrange" turns the list into one sortable column (drag a handle, or
Space and the arrow keys); a row belongs to the category above it, and nothing is saved
until Done.

People stand in a column beside the rooms from 880px of page, and below them when
narrower: join requests first (Let in / Not now), then those in a room, those around, and
one line naming who is away. Your own row opens your name in the space.
`PublicTreePreviewView` in the same file is the page for a tree you have found but not
joined.

### Room settings — `views/RoomSettingsDialog.tsx`
One dialog for a voice or text room, mounted once by the shell and opened with
`openRoomSettings` from any room menu (sidebar, space page, call header). Name, category
and door; "Seen from outside" (five switches and a preview drawn like the outside page,
only on a server with `outsideView`; with names off the other three about people are off);
"Members can pin messages" for text rooms; access rules and labels for the owner; delete,
which says what happens to people inside. One Save: it sends only what differs, and a
failed save keeps the edits. Access and labels save in their own dialogs, as in settings.
Showing more while people are inside waits until the room is empty, and the dialog says
so. The people inside get a toast when what is shown changes (`useOutsideNotice.ts`).

### Person — `views/UserPageView.tsx`
*How can I respectfully reach this person?* A centred column: avatar, name, the one
status worth saying, the status they share with you (`StatusText`: their line, then what
they are using), one primary action (go to their nest, or Knock), friend state as
secondary, the trees you share, and a line saying why you can see them. Friends also get
Message. No history, no "last seen", no statistics.

A shared status is never drawn for someone offline or Invisible: the server does not send
it then. In one-line places (Home, member list, a direct message's header) it follows
their presence words as "🎧 Mixing tonight", or "Playing Chess" when they typed nothing
(`PresenceLine`). Someone's role stands apart from it, at the end of the row. A
sidebar row has room for one phrase, so it shows the status only when there are no presence
words. Settings › Status chooses, for each space, whether it sees your line and what you are
using (two switches on the space's row), and the apps that may be
shown as what you are using; that list stays on the device (`lib/status.ts`).

### Conversation — `views/ChatView.tsx`
A direct message is the person's home in the main panel, because their sidebar row opens
it. The avatar and name open their profile (hover underline, tooltip); the subtitle is
their status; the header offers Join (or "Go to" their nest when you cannot join from
here, through `personNestAction`) and Knock (`useProfileKnock`). Never a second Leave.
A group's header keeps its member count and People in the `…` menu.

### Nest, before joining — `views/NestView.tsx` (`NestThreshold`)
*Am I ready, and do I consent to enter under these conditions?* It must not be mistakable
for being in the call. Header: room, space, the room's `…`. "You're outside Lounge. You
can't hear them and they can't hear you." A smaller, dimmed window holds the faces inside,
with what the room shows outside, and a dashed empty circle, "You, if you join"; then the
sentence saying what people outside see. Below it one bar: microphone, camera, anything
you publish (press to stop), and Join, which becomes the countdown ("Move here" from
another call, "Knock" where you must), then what joining reveals and who sees you arrive.
Listen only, quiet, failures, voted out and "you asked to join" appear inline. A closed
room shows only that it has closed, and the way back.

### Nest, inside — `components/media/LiveMediaStage.tsx`, `components/media/stage/`
*Who is here, who is talking, what is shared?* One 48px header: room name, space, how long
the call has run (or Reconnecting…), then **View**, **Chat** and full screen. Leave is not
here; it is in the dock.

Everyone is the same round picture with their name below, camera or not. **View** offers
four layouts, only for the person choosing:
- **Drops** (default): faces rest together. A voice lights one and grows it by one steady 10%.
- **Table**: a seat each, you nearest. The light on the table leans toward the voice.
- **Close-up**: whoever talks, large, the rest beside it. A click keeps someone there.
  The large picture never resizes.
- **Voices**: names in a list with a trace of each voice. Drag a name, or move it with the
  arrow keys. The order is kept on the device, per room.

A shared screen takes the stage in every view, with one row of equal faces under it. Shares
are opt-in: "Sara is sharing their screen" and Watch sit at the bottom above the dock, and
nothing is downloaded until Watch. One share is watched at a time; watching another stops
the first unless it is in picture in picture. Your own share is a line there (Preview, Stop).
Never show a shared window's title: it can reveal what someone is doing.

Everything about one person is in their card (`PersonCard.tsx`), opened by a click (in
Close-up the "…"), a right-click or Enter: Volume for you, Mute for me, Watch their screen,
Keep large, the whole camera picture, Picture in picture, hide their video, Stream info, then
what changes the call for them: mute or deafen for everyone, vote to remove.

How it is built:
- `layouts.ts` is pure: people and a box in, places out, on whole pixels, with a tail when
  not everyone fits. Change a layout there, with a test.
- `stageEngine.ts` moves the faces with springs outside React and sleeps when nothing
  moves. A face is one element for the whole call: a view change moves it and must never
  remount it, or its video restarts.
- Voice levels never go through React state (`subscribeVoiceLevels` in
  `lib/speakingActivity.ts`); the engine sets `--glow` and CSS fades it.
- Keep a face's own picture at a whole-pixel size and position. `useInitialLift` centres a
  single Persian or Arabic initial by its ink, not its line box.

Extra audio sources (system audio, one app, a second input) are satellites of their
person (`SatelliteCluster.tsx`, grouped in `audioSatellites.ts`): on the face, or on the
name's line in Voices; beyond what fits, a "+N". Each rings with its own level
(`sourceActivity`), never the person's. Remote ones open Volume for you and Mute for me (the
receiver strip, the same setting as the Mixer); your own say who hears it and open the
Mixer. App audio is named after the app, never a shared window's title.

**Chat** opens a 350px panel beside the call (`views/CallChat.tsx`): any text room, the
call's own space first, picked from the panel's title. It is `ChatView` with its header
hidden, because the panel names the room. Links to messages open inside the panel.

### Conversation — `views/ChatView.tsx`
A direct message is the person's home in the main panel, because their sidebar row opens
it. The avatar and name open their profile (hover underline, tooltip); the subtitle is
their status; the header offers Join (or "Go to" their nest when you cannot join from
here, through `personNestAction`) and Knock (`useProfileKnock`). Never a second Leave.
A group's header keeps its member count and People in the `…` menu.

### Nest, before joining — `views/NestView.tsx` (`NestThreshold`)
*Am I ready, and do I consent to enter under these conditions?* Tree, nest name, who is
inside by name, then what the user will reveal: microphone and camera with their real
state and a switch (or a note when a join preference fixes it), a screen share if one
is running, and who will see them here. One Join button that becomes the countdown,
and "Not now". Failures and "you asked to join" appear inline. A closed nest shows
only that it has closed.

### Nest, inside — `components/media/LiveMediaStage.tsx`, `MediaTile.tsx`
*Who is here, what is shared, what am I revealing?* One 48px header: name, tree, how
many are here (or Reconnecting…); a grid/focus toggle when there are two or more
videos; a view menu (Watch new shares automatically, off by default); fullscreen. The
body is one of:
- nobody on video: `VoiceRoom`, large avatars with names;
- video present: a grid, or the focused tiles with a filmstrip, and a `VoiceStrip` for
  people who are only talking.

Screen shares are opt-in. An unwatched share is a compact card under the stage ("Sara
is sharing their screen", Watch) and a sharing mark on the person's avatar; nothing is
downloaded until Watch. One watched share takes focus; two or more share the main area
equally; a pin makes one the focus. Your own share is a card (Preview, Stop) unless you
preview it. Tiles of remote video have Stop watching on hover/focus and in `…`, which
also holds Stream info (live numbers, polled only while open). Never show a shared
window's title: it can reveal what someone is doing.

Clicking a tile pins it. Leave is not here; it is in the dock.

Extra audio sources (system audio, one app, a second input) are satellites of their
person (`SatelliteCluster.tsx`, grouped in `audioSatellites.ts`): beside the avatar in the
voice room, inside the strip pill, as chips in a camera tile's top-left corner; beyond
three, two and "+N". Each rings with its own level (`sourceActivity`), never the
person's. Remote ones open Volume for you and Mute for me (the receiver strip, the same
setting as the Mixer); your own say who hears it and open the Mixer. App audio is named
after the app, never a shared window's title. People and tiles pop in, and fade and
shrink out, through `useStageMotion` (`stageMotion.ts`), armed only 2.5 s after the
stage connects.

### Conversation — `views/ChatView.tsx`, `components/chat/`
*What was said, and what do I want to say?* One view for a direct message, a group and a
text nest. A header (who or where, presence or member count, a `…` menu), a centred
reading column, the composer at the bottom.
- Bubbles are `bg-bubble-mine` at the right and `bg-bubble-theirs` at the left. Unless a
  theme names its own (`--bubble-mine`, `--bubble-theirs`), they are mixed from tokens in
  `styles.css`, and `lib/customThemes.ts` mixes the same amounts for the editor: change
  both together. Never `live`: nobody is "live" in a text message.
- Text is 15/22 (`.raven-chat-text`). In a group or text nest a run starts with the
  sender's name in their own colour and ends with their 34 px picture and one tighter
  corner (`last` in `rows.ts`). The picture is out of the flow, so a run that goes on
  changes no row's height.
- The time is inside every bubble (`lib/chat/timePlacement.ts`): a float at the end of the
  last line, which takes a line of its own only when it does not fit. Its side follows the
  line's direction, worked out from the words. Over a picture it stands on a scrim.
- Status is one drawing beside the time (`Tick`): a clock (sending), one tick (sent), two
  ticks (read) move into each other; an alert with "Not sent" and **Send again** /
  **Discard**. A message being sent is drawn by the same `MessageRow` as a sent one, with
  the place and height it will keep. Do not give it a look of its own.
- React, Reply and `…` appear on hover or focus; right-click opens the same menu. React
  opens the whole `EmojiPicker`, recent emoji first. The menu starts with up to six recent
  ones, or "React…" when there are none. There is no fixed set of quick reactions.
  Edit borrows the composer. Delete for everyone and Remove for me both confirm.
- The composer is one box, 48 px at rest with a 22 px corner; the reply bar and the tray
  are inside it. Its edges are the message column's, to the pixel: both leave out the
  scrollbar's room. It grows to eight lines. Send keeps its place when there is nothing to
  send, so the text never changes width.
- One line stands under the last message, for who is typing (start) and who has seen it
  (end). It is always there, so neither moves the messages.
- **Movement** (`components/chat/sheetMotion.ts`). The list and the box sit in a `ChatPane`,
  the box in its `ChatFoot`. Every change is laid out once, at its final place; the sheet
  is then put back where the eye last saw it and let go on the shared spring. Do not
  scroll the list, animate a height or add a transition to a row yourself: change the
  layout and `SheetMotion` makes the way there. Use its `toEnd`, `goTo` and `startAt` to go
  somewhere. All its springs have one stiffness, which is what lets a row whose offsets
  cancel stand still. Someone reading further up is never moved.
- Up to eight conversations stay mounted (`KeptChat`), out of sight and inert, so going
  back shows them at once. Anything in `OpenConversation` that listens to the window, marks
  things read or opens over the page must look at `active`.
- Message text can be selected and copied (`.raven-chat-text`); nothing else in the app
  can, so do not spread that class.
- The list is virtualized (`MessageList.tsx`). Do not render messages any other way: a
  conversation can hold tens of thousands.
- How tall a row is (day heading, "New messages", sender name) is decided in
  `lib/chat/rows.ts` from its own message and the one before it, and nothing else. The one
  after it may change its corner and its picture, never its height.
  Earlier pages are added in front while the person scrolls up; a row that changed its
  look when that happened would change height above what they are reading and the page
  would slip under them. When the store lets go of its oldest messages their rows stay in
  the list (`lib/chat/rowWindow.ts`): react-virtuoso loses its heights when rows go from
  the front. After any change to rows or the list, run
  `scripts/scrollprobe.ts` (see verifying.md).
- While the server is unreachable the header says so and what is written waits; it is
  not an error and gets no toast.
- Pinned messages (`PinnedMessages.tsx`, rules in `lib/chat/pins.ts`) exist only in a
  space's text rooms, and only when the server sends `chat.pins` (`pinLimits`); a direct
  message, group, Saved messages or Raven shows no pin anywhere. People who manage the
  room get Pin and Unpin in a message's `…` menu; when the room lets members pin
  (`summary.canPin`), members who can write get Pin too and Unpin on the pins they made;
  an author gets Unpin on their own pinned message (`pinActions`). The people who run the
  room see a "Members can pin" switch at the foot of the popover; the server writes each
  change into the room as a line ("Mina let members pin messages"). A pinned message shows a small pin
  beside its time, tooltip "Pinned by Sara · 11 October 2026, 10:42". The header's pin
  button (tooltip "Pinned messages") opens a popover listing them newest pin first:
  author, a two-line excerpt (attachments read as "Photo", "Poll"…), and "Pinned by Ava ·
  Mon". Choosing one closes the popover and goes to the message (`MessageList`'s `goTo`,
  which loads that part and marks the row). Up, Down, Home and End move between entries.
  It is fetched on each opening and then kept in step by incoming messages
  (`syncPinned` in `reducer.ts`). No count on the button, no notification, no system
  line for a pin: pinning is a quiet bookmark for the room, not news.

State comes from `useChat(data)` in `useChat.ts`, a store outside React
(`lib/chat/store.ts`). Read it with the selectors there (`useConversation`,
`useChatSelector`, `useTreeChatSummaries`, `useMessagesUnread`) so a new message
re-renders one row and not the shell.

### All conversations — `views/MessagesView.tsx`
Every direct message and group, newest first (a direct message nobody has written in is
left out, `isEmptyDM`), with a preview line and an unread count.
Archived conversations are folded at the bottom. "New message" and "New group" only offer friends.

### Settings — `shells/ravenv1/UserSettings.tsx`, `views/TreeSettingsView.tsx`
User settings, grouped: **You** (Profile, Status, Messages, Signed-in devices), **App** (Appearance,
Audio and video, Hotkeys, Voice overlay, Tray, Notifications), **System** (Server, Updates,
About). About shows the version and one row, Open-source licences, which opens
`views/LicencesView.tsx` as a view in the main panel (kind `licences`, with Done): the
projects Raven is built on, grouped by licence, each licence text collapsed. It reads
`src-tauri/THIRD-PARTY-NOTICES.md`, which `scripts/third-party-notices.ts` generates, through a
lazy `?raw` import. Tree settings:
General, Who can join, Members, Room access, Labels, and Delete for owners. Room access is a
list of rules by person and one dialog (who, where, what, until); what a limit means is told
to the person in the room itself (`RoomAccessNote`), never only in settings. In the lobby
`RoomMeta` puts their limit and the first label in plain words beside the name: no chips and
no lock, and the end of the row is left to Join and the menu. Labels can be turned off in
Settings › Appearance. Pieces are in
`SettingsScaffold.tsx`; hotkeys, overlay and updates have their own panels under
`components/`.

### Mixer — `MixerView` in `views/index.tsx`, `components/AudioMixerPanel.tsx`
The deep basement: every source, level and processor. It opens in the main panel from
the dock's last button, so muting stays one click away. Its header has "Audio settings" (opens
Settings › Audio and video) beside Done; that page has an "Open Mixer" row. Presentation only.

### Pickers — `components/nest/VideoPickers.tsx`
Screen and camera choosers in a `Dialog`. Thumbnails, a switch for sound, quality as
one select with the resulting size written under it.

### Picture in picture — `components/media/PictureInPictureWindow.tsx`

A small window per video, opened from a person's card or the action on a shared screen. Others'
cameras and shares and your own camera can open one; your own share cannot. The stage
then says it is in its own window and offers to bring it back, so the video never plays twice.

The window never takes focus, so a click leaves the keyboard with the game underneath, and
everything in it is also on the stage. Dragging is `startDragging` on mouse down, not a
drag region, which would maximize on a double click. Hover shows Back to the call and Close.
It remembers the last spot per kind (camera, screen) in `localStorage`. Without a spot,
windows stack up from the bottom-right corner. Black and white are allowed here, as a label
over video.

The window always has the picture's shape: `src-tauri/src/pip_window.rs` holds it during a
resize on Windows, and the page corrects it after the drag elsewhere.

Check it with `drive.ts --window pip`, or `pip:screen` and `pip:camera` when both are open.

### Outside the shell
`RavenShellV1.tsx` also renders the loading line, sign-in (server address collapsed to
one line with "Change"), "Can't reach your server", and the update-recovery screen.
`components/VoiceOverlayWindow.tsx` is a separate always-on-top window with a native
fixed size. `components/studio/StudioWindow.tsx` is not opened from anywhere today.

## Recipes

### Add a view
1. Add a kind to `RavenView` in `state.ts`, and to `viewKey` in `RavenShellV1.tsx` if it
   has no `id`.
2. Add a case in `MainView` (`views/index.tsx`) and the component under `views/`.
3. Decide whether it needs a `ViewHeader`. A header earns its place when there are
   actions for the whole view; otherwise start with content.
4. Give it a way out that calls `onBack`.
5. If it needs navigation of its own, follow settings: put it in the sidebar's place,
   not beside the sidebar.

### Add a setting
1. Pick the category by who it affects, not by which subsystem implements it.
2. `SettingsToggleRow` (inside `SettingsRows`) for on/off; `SettingsChoice` when each
   option needs a sentence. Apply on change.
3. Where the value is stored decides how much work it is. Device-local settings already
   have homes (`media.setNetworkActivity`, the overlay and hotkey commands). A value in
   `UserPreferences` is a server contract: adding a field needs the Go API and the
   bundled sidecar, so raise it with the user instead of quietly adding one.
4. If it changes what the user reveals, make it visible at the moment of risk too. The
   join preferences are mirrored on the threshold for this reason.

### Add a dock control
Only for something that is the user's own signal and wanted in every call. Otherwise
put it in a popover or the Mixer.
- Use `DockControl`. `label` is the action the click performs ("Mute"), `description`
  is the present consequence ("People here can hear you."), `shortcut` comes from the
  hotkey settings.
- `tone`: `neutral` for a channel that is open as expected, `cut` when the user has
  closed it. For something closed by default: `off`, `ready` (chosen but not being
  sent: an outline) and `on` (confirmed as sent: the fill).
- Decide the tone from engine state, not from the last click. `localVideoStatus` in
  `mediaState.ts` turns a source into `off`, `ready`, `starting`, `live` or `error`.
  A control that only lights up on confirmation looks dead outside a call, and its
  second click starts the device again instead of stopping it.
- Change the icon with the state, not just the colour.

### Show a new per-person state on the stage
Add it to `NativeMediaTile` (`useNativeMediaTiles.ts`), then draw it on
the face: a short note under the name through `personNote` in `stageState.ts` (one note at a
time, the most useful first), or a mark in `FaceMarks` (`stage/Face.tsx`). Both read in every
view. Add it to `sameTile` in `useStageFaces.ts`, or the face will not redraw when it
changes. Draw it only when it deserves attention.

### Add something that reaches the user (a new pending kind)
Extend `PendingItem` and `derivePending`, then `pendingSummary` and the actions in
`PendingList` (`Inbox.tsx`). It then shows in the sidebar, the inbox and Home at once.
Follow the knock rule: answering must be light, and ignoring must be acceptable.

### Report a new failure
- The action failed but nothing is at risk: let the toast speak.
- The user is in a form: inline, `role="alert"`, next to the control.
- A device stopped working: set it through the media adapter so the dock chip shows it,
  and say whether they are still audible or visible.
- The connection dropped: status text in the stage header and call chip
  (`text-warning`), not a modal.
Never replace the view, and never leave the user unsure whether others can hear them.
