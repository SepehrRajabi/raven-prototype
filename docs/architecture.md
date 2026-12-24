# Raven Architecture

Raven is a desktop-first application. The React UI runs inside Tauri v2 and communicates with a local/dev Go Fiber API over HTTP. RTC media is handled by LiveKit after Raven admission succeeds.

## Components

- `apps/desktop`: Tauri v2 shell, React, TypeScript, Tailwind, and shadcn/ui-style components.
- `services/api`: Go Fiber API with SQLite persistence and LiveKit Go SDK token issuance.

## Domain

The primary meeting entity is a **Nest**. A user can belong to multiple active Nests simultaneously. Admission is modeled separately from membership:

- `nest_members` stores creator, moderator, and participant membership.
- `nest_invitations` stores explicit username-based invitations.
- `nest_join_requests` stores approval-needed access requests.

Invited users can join immediately. Uninvited users who enter a Nest code or link wait until a creator or moderator accepts their Join Request.

## Sign-in sessions on the desktop

A session id is a bearer token. The main window keeps every saved account's session in the
operating system's credential store: the macOS Keychain, Windows Credential Manager, or the
Secret Service on Linux (GNOME Keyring, KWallet). They sit in one entry, service
`app.raven.desktop`, key `sessions`, read once at start through the `secret_get`,
`secret_set` and `secret_delete` commands (`src-tauri/src/secrets.rs`). Only the main window
may call them. `localStorage` keeps the rest of each saved account (server, user, names) and
the active server address.

On the first start after updating, sessions an older version left in `localStorage` are
copied into the credential store and then removed from `localStorage`. When no credential
store answers (a Linux session without a Secret Service, for example), sessions stay in
`localStorage` as before, and the reason is written to `ui-errors.log`. If the store stops
answering later, sessions go back to `localStorage` for that run.

Raven says this once in the window, and Settings › System check shows it for as long as it is so.

## Starting on the desktop

`src-tauri/src/startup.rs` runs first and makes sure a Raven that cannot start says why. It
checks what has to be there before a window can open (a display on Linux; WebView2 and Media
Foundation on Windows), turns an error or panic during startup into a message, and waits 20
seconds for the page to call `startup_page_ready`. On Linux it also watches WebKit's page
process: when that ends, Raven leaves the call and shows what WebKit printed. The messages are
plain GTK or Windows dialogs, because the web view may be what failed, and are also written to
`startup.log` beside `ui-errors.log`. macOS only gets the log. The AppImage has one more check
before any of this, for libraries the loader would refuse Raven without
([releasing.md](releasing.md)).

Parts Raven can do without never stop it. `src-tauri/src/system_check.rs` looks at them when
Settings › System check is opened; the wording and install commands are in
`lib/systemCheck.ts`.

## RTC

Raven uses LiveKit for realtime media. The API uses LiveKit's Go packages to issue a LiveKit access token, valid for 5 minutes, only to users whose Nest membership state is `joined`. The LiveKit session name is derived from the internal Nest id, while the product UI continues to use Nest terminology.

Losing the right to be in a call removes the person's LiveKit participants at once. Because a removal is a single request, the API also reconciles LiveKit every 30 seconds (`livekit_reconcile.go`): it lists the participants of every `raven-nest-*` room, removes anyone the database no longer allows in that call, and applies server mute, deafen and listening only again where a participant's permissions have drifted. It talks only to the server's own LiveKit, so it works the same in the self-host bundle.

Voice rooms store the outside visibility setting and a pending value for
increases during an occupied call. The API projects rosters and scopes live
events using the current setting and the viewer's active call seat. Clients
can report their own enabled media signals. The API process clears reports
on leave, disconnect or room closure. Settings persist across restarts.

Sign-in tokens (`X-Session-ID`) are stored only as SHA-256 hashes, in `auth_sessions.token_hash` and as the key of `fiber_sessions`. Each session has a separate public id for listing and revoking. Stored times are UTC text with nine fractional digits (`database.Timestamp`), so text order is time order; rows written before this format trim trailing zeros and can sort out of order only within one second.

Local development defaults:

```text
LIVEKIT_URL=ws://127.0.0.1:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret
```

The API refuses to start with these development credentials (or with `LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET` unset) when it listens on a non-loopback address or `LIVEKIT_URL` points at another machine.

The desktop app publishes camera, microphone, and display-share tracks through LiveKit and renders remote participant media in the Active Nest screen.

### Desktop media engines

All media is native (Rust); the WebView only presents state and bounded frame streams. A user joins a Nest's LiveKit room as up to three participants:

- `<userId>#audio` — the audio sidecar (`src-tauri/src/audio`). It captures, processes (voice processing, the per-channel processor chain, a safety limiter), and publishes every local audio source, and it subscribes to, shapes, mixes, and plays every remote one.
- `<userId>#video` — the video publisher (`src-tauri/src/video`) for camera and screen/window shares.
- `<userId>` — the native viewer, which receives remote video.

A new native join on a server with held entry connects before sending an entry notice: the audio sidecar alone where the server advertises `voiceFirstEntry`, all three participants otherwise. With voice first, the call opens as soon as the voice is ready and the video roles connect behind it; faces come from the voice side until they do, and video that fails to connect is retried without ending the call. The server makes the connections hidden and grants no send or receive permission. Local microphone capture can warm up during the hold. After the countdown, or immediately in an empty room, the server checks entry again and applies current permissions. The app registers participation and then lets the native engines publish and subscribe. An unsuccessful connection sends no notice. Cancelling or failing after the notice withdraws it. Switching calls leaves the current call before connecting to the next one. Reconnecting to a dropped call skips the hold and notice.

Rules the engines are built around:

- **State and side effects are separate.** The mixer model (`AudioEngineState`, `VideoEngineState`) sits behind a short-lived state lock. The LiveKit connection and capture runtimes sit behind a separate async `ops` lock (`AudioRuntime`, `VideoRuntime`). Commands are async: take `ops`, change the model under the state lock, release it, do the network and device work, then merge the result. Nothing awaits the network or opens a device while holding the state lock, and nothing blocks the UI thread. A room connect gives up after 30 s, Leave or Cancel ends one at once, and a room close is waited for at most 3 s before it finishes in the background, so a dead network cannot hold `ops` (and with it mute, gain and leave).
- **The model is the desired state.** A reconcile pass makes publications and capture runtimes match it. That is how a reconnect, a device change, or a failed publish heals: the same pass runs again.
- **Devices are followed, not assumed.** Playback and capture open a device in its own format, follow the system default, fall back to it when a chosen device disappears (keeping the choice), and keep retrying.
- **A Bluetooth headset's call mode is the user's choice.** Opening a Bluetooth headset's microphone makes the system move the whole headset to call mode (mono, often 16 kHz, for its speakers too). With "Headset call mode" off (in the microphone's menu, on by default, kept on the device), capture opens the computer's own microphone instead, else a wired one, never a virtual device or a phone; the chosen device is kept. With no other microphone it still uses the headset, so the user is heard. Capture re-reads the setting while running. macOS only: the kind of connection is read from CoreAudio, and elsewhere the switch is not shown (`audio/headset.rs`). It covers Raven alone; another app using the headset's microphone still puts it in call mode. On macOS the output also reopens when its device's rate or channel count changes, since the stream would otherwise stay at the format it was opened in.
- **Capture runs only when needed.** An enabled local source holds its device open while the user is in a call (from join until a real leave, across the app's own reconnects) or the Mixer is on screen. Leaving releases the microphone, and unpublishes app and system audio that is not part of a screen share, so it is not sent to the next call unless published again.
- **Noise suppression is a live control.** The microphone's mode (Off, Standard, Strong, Studio) and depth are read by the capture thread, which fades to the new suppressor, so changing them mid-call never reopens the device. Studio's model (DeepFilterNet 3, vendored in `src-tauri/vendor/deep_filter`) is built on a thread of its own and runs on another, never on the audio thread, which only hands it each 10 ms and takes back the result 20 ms later (a late result is replaced by the uncleaned signal); if it can't keep up on this computer, Strong takes over for the rest of the call and the user's choice stays Studio. Echo cancellation and automatic gain are still part of the capture's identity and do reopen it. A listener can also run Strong on one person's microphone, on their own side only.
- **Speaking is detected, not guessed from loudness.** Each microphone, local or received, goes through WebRTC's voice detector on the machine that hears it; only the resulting probability reaches the UI.
- **A screen share's sound follows its picture.** The publisher marks the audio captured with a share in the audio sidecar's participant metadata (`screenShare`), sent before the track is published. A listener subscribes to such a track only while their viewer is set to receive that person's screen, so Watch and Stop watching cover picture and sound. Shared system or app audio that belongs to no share is unmarked and always received. The web client has no Watch step: it shows every share, so it plays every share's sound.
- **Mute keeps the track.** A muted source stays published (its samples are zeroed in the capture path), so unmuting is instant and a source keeps one track identity; peers keep their own strip settings for it. Server mute, and a room someone may only listen in, are the exceptions: LiveKit takes publishing away from `#audio`, the engine reads that permission into the model, and reconcile publishes nothing and releases the device. Lifting it leaves the microphone off.
- **Sound cues are played by the engine, into the call's output.** Mute and unmute, a profile knock, a share starting or stopping, someone joining or leaving, someone raising a hand, and the join heads-up are synthesised in `audio/cues.rs` (no sound files) and mixed into the playback bus before the echo-cancellation reference is taken, so they follow the chosen speaker and the canceller removes them from the microphone. Deafen silences all of them except your own mute toggle. Your own deafen also mutes your microphone, and undeafening turns it back on only if the deafen muted it. Two settings shape it: others' shared system and app audio can keep playing while voices go silent (off by default), and your own shared audio keeps being sent unless you turn that off (on by default). Joined and left are decided natively from the other person's `#audio` participant arriving or leaving (never for the people already in the room, never during a reconnect, and not for a quick reconnect of theirs). The switches and volume are kept on the device with the other media settings and pushed to the engine.
- **A raised hand asks the room, not a host.** "I'd like to speak" is a marker on the person's own participation (`POST /v1/nests/:id/session/state`, see `docs/api.md`). The server orders the line and sends only places, never times. The client lowers the hand itself after about 3 s of the owner's own speech with the microphone live (`lib/raisedHand.ts`); speech while muted or server-muted does not count. "Your turn" is decided on the device from the voice activity already in the call: first in line and no one else speaking for 1.5 s. The hand cue plays when another person's hand goes up, never for hands already up when you arrive.
- **A microphone that fails does not keep anyone out.** Joining needs a connection, not a working microphone. If a track cannot be published the call opens anyway, the user is told, and publishing is tried again.
- **A dead connection is shown within seconds.** LiveKit takes about 15 s to report one. The audio engine reads the connection's statistics every second (`audio/link.rs`) and shows "Reconnecting…" when nothing arrives for 3 s (7 s in a silent room), or when nothing the user sends is answered for 8 s although others can still be heard.
- **Voice goes ahead of video.** When the user's upload fills up, packets queue and the voice arrives late. The audio engine sees it in the round trip (200 ms above the connection's own, or 15 % loss, for 3 s) and publishes camera, screen and shared sound small first, then the voice at a lower bitrate if that was not enough. Quality returns after a minute without trouble, and later each time that brings the trouble back. Nothing is sent to measure this; the figures stay in the engine.
- **Video is received at the size it is shown, and only while it is seen.** Each picture tells the stream server the size of its box and its window (`video/layers.rs`). The viewer asks LiveKit for the simulcast layer that fits and pauses a picture nobody sees for 1.5 s: hidden, scrolled away or in a minimised window.
- **Video nobody can see is not sent.** A camera waits while the user is alone in the room. A screen share waits until someone watches it. Viewers already tell the call which shared screens they show, for the list of who is watching; `raven.reports_watching` marks a client that does this, and older clients count as watching. A camera with other people in the room is always sent, because knowing whether it is looked at would tell its owner who is looking.
- **Server deafen is also enforced by the people speaking.** Each publisher refuses its tracks to the connections of someone a moderator deafened, so another of that person's connections cannot hear the call either.
- **A lost room is rejoined by the app.** The engines report why a connection was lost; the UI rejoins with fresh tokens and backoff, except after a duplicate sign-in, a removal, or a closed room.

- **The call is one set of faces with four layouts.** Each person in a call is one element for as long as they are there; Drops, Table, Close-up, Voices and the row under a shared screen only move it (`apps/desktop/src/components/media/stage/`). Layouts are pure functions, and a small engine outside React moves the faces and stops when nothing moves. The chosen view and the order in Voices stay on the device.
- **Scenes draw a room as a place.** The desktop app no longer shows scenes in a call; the server and `components/scene/` still have them, as described here. A nest in a tree can name a built-in scene (`nests.scene`, `docs/api.md` › Scenes). The desktop app ships each scene as a backdrop, a foreground image with alpha and a manifest of places (`apps/desktop/src/assets/scenes/`, rendered by `tools/scenes/<id>/build.py` in Blender). People in the call are line figures standing at the arrival point or sitting in a place (`components/scene/`, `lib/scenes/layout.ts`). A place is temporary session state like the raised hand (`session_participants.place`, one person per place by a unique index); it is cleared on leave and on a scene change, and only the people in the call see it. Cameras and screen shares stay on the tile stage; the scene shows a line that switches to it. "Show as tiles" is per viewer and lasts only for that call.
MobileNative, the native Android app, uses these same Rust media engines and React
app state. A local Tauri plugin under `src-tauri/plugins/raven-mobile-native` adapts
Android permissions, audio focus, Activity lifecycle and CameraX frames.
Engines ask `media_eligibility` whether media may run, which stops pending capture
when the app goes to the background or leaves a call; on desktop it always allows.
React remains the call supervisor, through a per-shell `CallHost`, so calls run only
in the foreground for now. See [Android (MobileNative)](development.md#android-mobilenative).

### Desktop windows and native commands

The desktop app has one page, loaded in several windows: `main`, the voice overlay (`voice-overlay`), picture-in-picture windows (`pip-*`), and Nest and Studio windows (`nest-window-*`, `studio-window-*`) that the current UI does not open. Each window may call only the native commands it needs:

- `src-tauri/app_commands.rs` lists every command `lib.rs` registers. `build.rs` hands the list to Tauri, which turns on its access control for them, and generates the main window's permission set (all of them). A unit test fails when the list and `generate_handler!` differ.
- `src-tauri/permissions/windows.toml` holds the smaller sets for the overlay, picture-in-picture and Studio windows, and `src-tauri/capabilities/*.json` assigns sets to window labels. A command no capability grants is refused.
- `MAIN_ONLY` in the same file names the commands that start capture or a screen share, list cameras, screens or windows, join a call, list the apps that are open, open a Workshop path, or read a file the page names. `src/ipc_scope.rs` refuses them in Rust for every window but `main`, whatever the capability files say.
- Commands that read a file by path (`attachment_prepare`, `library_stage`, `read_ravenpack`) accept only paths the person dropped on a window or chose in the native pack picker during this session (`src/picked_paths.rs`, kept in memory only).
- Release builds set a content security policy (`tauri.conf.json`): scripts only from the app itself, no workers, frames, plugins, `<base>` or form posts. Images, media and connections may reach any `http(s)`/`ws(s)` address, because each person chooses their own Raven server. Development builds (`tauri dev`) run without it.

## Text chat

Direct messages, groups and text Nests are served by the same API process and stored in the same database as everything else; there is no separate chat service, socket server or broker. A message is written with an ordinary HTTP request, which is answered only after the row is committed. It reaches other people over the event stream the client already holds open (`GET /v1/nest-events`), as a second server-sent event name, `chat`.

The stream is allowed to lose events. What makes delivery complete is a counter on each conversation that increases by exactly one for every change, inside the transaction that makes the change. A client that receives a number more than one above what it has, or that has just reconnected, asks for everything after its number (`GET /v1/chat/conversations/:id/changes`). A client-chosen id on every send makes a retry return the first result instead of storing a second message. A Tree's voice and text Nests are grouped and ordered through two overlay tables, so the Nest tables are unchanged.

On the desktop, chat state lives in a store outside React (`apps/desktop/src/lib/chat`) built from pure functions, and the message list is virtualized. The design, its invariants and the acceptance criteria are in [chat.md](chat.md); measured results are in [chat-testing.md](chat-testing.md); running it is in [chat-operations.md](chat-operations.md).

### Desktop file transfers

The main window declares attachments and sends messages. The Rust transfer engine
reads and writes the bytes on disk and sends progress snapshots to the window.
It uses parallel HTTP/1.1 requests over TLS, with plain HTTP available on loopback
for local development. Four connections start, and one more is added for as long as
each makes the transfer faster, up to eight. They work independently, so a slow or
failed chunk does not hold up the others. Two uploads and three downloads run at once,
smallest first, and files up to 16 MB may start beside them.

Calls come first (`transfers/priority.rs`). During one, files share a single paced
connection. It starts at 40% of the speed measured outside a call and goes up by 10%
every two seconds while the call's ping stays within 20 ms of its resting value. When
the ping rises by 50 ms the speed is halved, and near the speed that caused it the
climb is 2% at a time.

An upload reads the original file and asks the server which chunks it already has
when starting or retrying. Downloads verify each chunk's SHA-256 and keep verified
progress in a partial file beside the destination. What a download has is noted every
two seconds and when it stops; after a crash it is checked against the disk, and at
most those seconds are fetched again. The partial file is deleted if the sender stops or
deletes the file. Once complete, Raven marks the
file as downloaded on Windows and macOS and renames it without replacing an
existing file. Native pickers, drag and drop, and clipboard grants control which
local paths the engine accepts. A grant records the selected file's size and
modified time for up to seven days so a queued message can hand it over after a
restart. Account-specific transfer records persist in app data, while session
tokens stay in memory. Account exports stream to the destination
chosen in the native save dialog.

## Desktop update system

The desktop updates itself with the official Tauri updater plugin and a fixed public key (`src-tauri/src/updater.rs`). It reads one static manifest, `https://updates.rvn.bluehour.cloud/latest.json`, tells the user when a newer version exists, and downloads and installs only when asked and never during a call. The private key stays on the release workstation. The API's only part is a minimum-client-version gate (`internal/http/compat.go`). See [releasing.md](releasing.md).

The homelab uses one Raven Compose project with PostgreSQL, Redis, LiveKit, the API and a static `releases` container, on a private Raven network plus the existing `proxy` network. `updates.rvn.bluehour.cloud` serves only release files; `mimir.rvn.bluehour.cloud` is the API.
