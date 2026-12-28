# Releasing Raven

Raven's desktop app updates itself with Tauri's signed updater. There is no update
server and no dashboard: one file on the Raven host, `latest.json`, says which version is current,
and one script, `release.ps1`, builds, signs and publishes.

```
release.ps1 (this PC)                    raven: /srv/raven/releases/          a friend's Raven
  build Windows (here)                     0.1.0/Raven_0.1.0_x64-setup.exe     reads latest.json,
  build Linux (Docker in WSL)   scp ──►    0.1.0/Raven_0.1.0_amd64.AppImage    says "update available",
  sign and verify both (here)              0.1.0/latest.json                   downloads and restarts
  write latest.json last                   latest.json                         when the person asks
```

The files are served at `https://updates.rvn.bluehour.cloud`.

## Releasing a version

1. Set the same version in `apps/desktop/package.json`,
   `apps/desktop/src-tauri/tauri.conf.json` and `apps/desktop/src-tauri/Cargo.toml`.
2. Optionally write `docs/release-notes/<version>.md`. The app shows it as "What's new". `build`
   also puts the notes of every older file in `docs/release-notes/` in `latest.json`, so someone
   several versions behind sees everything they are getting.
3. Regenerate the licence notices and commit them with the version:

   ```powershell
   cd apps\desktop; bun scripts/third-party-notices.ts
   ```

   The installer bundles `src-tauri/THIRD-PARTY-NOTICES.md` and Settings › About shows it.
   `release.ps1` does not run the script yet.
4. Commit.
5. Build and sign both installers:

   ```powershell
   .\release.ps1 build -Version 0.1.1
   ```

   They land in `.release\0.1.1\`. These are the files to send a friend for a first
   install. Try them yourself before the next step.
6. Publish:

   ```powershell
   .\release.ps1 publish -Version 0.1.1
   ```

   It first refuses a build that was not made from a commit on this branch (a rehearsal
   built with `-AllowDirty`); only a `-Scratch` publish accepts one.
   This uploads the installers, checks their hashes on the Raven host, switches `latest.json`, then
   downloads everything back through the public address and compares it with what was
   built. Every Raven that is open notices within six hours, or at once with **Settings →
   Updates → Check now**. The same switch rewrites the download page at
   `https://updates.rvn.bluehour.cloud/` for first installs; `repoint` rewrites it too.

   Two optional flags publish to the outside services too, for a PC that can reach them:

   ```powershell
   .\release.ps1 publish -Version 0.1.1 -Docker -GitHub
   ```

   `-Docker` pushes the [server images](#server-images) before the update host switches.
   `-GitHub` creates the [GitHub release](#github-release) after it. Without the flags only
   Vala is touched. If a flagged step fails, run `images` or `github` on its own afterwards.

`.\release.ps1 status` shows what is on the server and what is being offered.

A fresh install signs in to `https://mimir.rvn.bluehour.cloud` by default; `-ApiUrl` on
`build` changes that.

## Web app

The app also runs in a browser, for iPhones: `https://updates.rvn.bluehour.cloud/app/`.
In Safari, Share → Add to Home Screen gives it an icon and a full screen. Calls end when
the phone locks or the app is in the background; chat is not affected. The `Web app`
workflow publishes `Raven_X.Y.Z_web.zip` on the GitHub release; unzip it to `web\dist` and
upload it by hand (or build it with `cd apps\desktop; bun run web:build`):

```powershell
ssh raven "rm -rf /srv/raven/releases/app.new"
scp -r web\dist raven:/srv/raven/releases/app.new
ssh raven "cd /srv/raven/releases && rm -rf app.old && { [ ! -d app ] || mv app app.old; } && mv app.new app"
```

The releases container never caches `/app/` itself (`infra/raven/releases-nginx.conf`), and
the API allows the page's origin (`RAVEN_CORS_ALLOWED_ORIGINS` in `infra/raven/compose.yaml`).
Both are read when their containers start: after copying the nginx file to
`/srv/raven/releases-nginx.conf`, run `docker compose restart releases`, and after updating
`compose.yaml`, `docker compose up -d api` (both in `/srv/raven`).

## Server images

People who host their own Raven server run it from Docker Hub images
(`soroushtaheri/raven-api`, `soroushtaheri/raven-admin`; guide: `docs/self-hosting.md`).
Publish them with `publish -Docker`, or on their own:

```powershell
.\release.ps1 images -Version X.Y.Z            # :X.Y.Z and :latest, linux/amd64 + linux/arm64
.\release.ps1 images -Version X.Y.Z -DryRun     # builds both platforms, pushes nothing
```

It builds with buildx in WSL, from the commit this version's installers were built from.
With no build of that version on this PC it builds the last commit instead, which needs a
clean tree. `-DryRun` always builds the last commit. `-NoLatest` skips `:latest`. Run
`docker login` inside WSL once; the password stays in WSL's Docker config. It prints each
pushed image's digest. After pushing, set the release as the `RAVEN_IMAGE_TAG` default in
`infra/self-host/compose.yaml` and `.env.example`, so a new self-host install starts on a
named release rather than whatever `latest` is that day.

The API image fetches Go modules from `proxy.golang.org`, then from their source
repositories. If this PC's network is refused downloads there, set a fallback before the
command, for example `$env:RAVEN_GOPROXY = "https://proxy.golang.org|https://goproxy.cn|direct"`.
`go.sum` and Go's checksum database still check every module, but the fallback proxy sees
which modules are fetched and the build depends on it being up. It is off unless set.
Paste `infra/self-host/DOCKERHUB-api.md` and `DOCKERHUB-admin.md`
into their Docker Hub repository pages when it changes.

## GitHub release

The installers can also be downloaded from
[GitHub](https://github.com/raven-collective/raven-prototype/releases). Publish them with
`publish -GitHub`, or on their own from a PC that has this version's build:

```powershell
.\release.ps1 github -Version X.Y.Z
```

The release holds the Windows installer, the AppImage and `SHA256SUMS` from this command,
and the [Linux packages](#linux-distribution-packages) and [macOS builds](#macos-builds)
from GitHub Actions, with the release notes and install steps for all of them as its text
(`infra/release/github-release.md`). The server is not attached: self-hosters use the
Docker images, and the text links to them. Raven does not update from GitHub; it only ever
reads `latest.json` on the Raven host.

### Two ways in, one release

Pushing a `v*` tag runs both workflows, and each publishes its files on that tag's GitHub
release when its builds and checks pass. `release.ps1 github` pushes the tag itself, so a
normal release needs nothing more. Whichever gets there first creates the release, with the
same text; the other adds its files to it:

- The command usually creates it, since the workflows take several minutes. They then add
  their files, about 20 minutes later on a cold cache.
- A tag pushed by hand (`git tag -a vX.Y.Z -m "Raven X.Y.Z" && git push origin vX.Y.Z`)
  gets a release with the Linux packages and macOS builds only. Running the command for
  that version later adds the Windows installer, the AppImage and `SHA256SUMS`.

Neither side replaces a file that is already on the release. A workflow skips its files
when its checksum file (`SHA256SUMS-macos`, `SHA256SUMS-linux-packages`, `SHA256SUMS-flatpak`) is already
there, and stops if only some of its files are, naming the ones to delete. The command
adds only what is missing and compares the rest with its build.

A tag that doesn't match the app's version (`tauri.conf.json`) builds but is never
published. That catches a forgotten version bump, and makes a test tag safe: for example,
push `v0.0.0-signing-test` to check the macOS release signing, then delete the tag.

A tag on GitHub, from either path, also publishes nothing to the Raven host: `latest.json`,
the updater files and the Docker images still come only from `release.ps1`.

This makes code public, because the repository is. The command tags the commit the
installers were built from as `vX.Y.Z` and pushes the tag. It also moves GitHub's `main`
forward to that commit, and stops if GitHub's `main` has diverged. Commits after the
release commit stay local. Rehearsal builds are refused. It needs `gh auth login` once.

A release that already exists gets only the files it lacks. The command then downloads its
own files back and stops if one differs: bump the version instead. If an upload died half
way, the command names the draft to delete before running it again.

## Linux distribution packages

GitHub Actions (`.github/workflows/linux-packages.yml`) builds native packages next to
the AppImage. Each is built in its family's oldest supported release, then installed with
the distro's package manager on the releases listed, where the binary's libraries are
checked:

| Package | Built on | Install-tested on |
| --- | --- | --- |
| `Raven_X.Y.Z_amd64.deb` | Ubuntu 22.04 | Debian 12, 13; Ubuntu 22.04, 24.04 |
| `Raven_X.Y.Z_x86_64_fedora.rpm` | Fedora 44 | Fedora 44 |
| `Raven_X.Y.Z_x86_64_el10.rpm` | AlmaLinux 10 | AlmaLinux 10, Rocky Linux 10 (EPEL and CRB enabled) |
| `Raven_X.Y.Z_x86_64_opensuse.rpm` | openSUSE Leap 16.0 | Leap 16.0, Tumbleweed |
| `raven-desktop-X.Y.Z-1-x86_64.pkg.tar.zst` | Arch Linux | Arch Linux |
| `Raven_X.Y.Z_x86_64.flatpak` | the `.deb`, on the GNOME 51 runtime | installed in the build container, then its libraries, GStreamer elements and PipeWire tools are checked inside the sandbox (`infra/release/flatpak/check.sh`) |

It runs on pushes and pull requests that touch the desktop's Rust side or the packaging,
on every `v*` tag, and by hand. Each run keeps the packages as workflow artifacts. On a
release tag they also go on the GitHub release with `SHA256SUMS-linux-packages` (see
[Two ways in, one release](#two-ways-in-one-release)). The Flatpak is published by a step of
its own, with `SHA256SUMS-flatpak`, so neither waits for the other. If that step failed, run it again on
the tag:

```sh
gh workflow run linux-packages.yml --ref vX.Y.Z -f attach_to_release=true
```

The packages are not signed, and the in-app updater only knows how
to replace the AppImage: Raven installed from one of these packages still says when a
new version is out, but installing it from Raven fails, so people update by installing
the new package. The Flatpak knows it can't replace itself, and Settings › Updates leads to
the GitHub releases instead of offering to install.

The updater replaces the AppImage only when Raven was started from the AppImage file,
which sets `$APPIMAGE`. Run from an unpacked AppImage (`--appimage-extract`) that
variable is unset, and Tauri's updater would write the new AppImage over the program
inside the folder. Raven checks for this before downloading, says it can't update
itself, and offers the download instead.

To build one locally, with Docker, from the repository root (after `bun run build` in
`apps/desktop`):

```sh
docker run --rm -v "$PWD:/src" -w /src fedora:44 sh -c \
  'infra/release/linux/install-build-deps.sh && infra/release/linux/build-package.sh rpm out fedora'
```

## macOS builds

GitHub Actions (`.github/workflows/macos-builds.yml`) builds the app for both kinds of
Mac, each natively on a runner of that kind:

| Build | For | Built on |
| --- | --- | --- |
| `Raven_X.Y.Z_aarch64.dmg` | Apple silicon (M1 and later), macOS 13+ | `macos-26` |
| `Raven_X.Y.Z_x64.dmg` | Intel, macOS 13+ | `macos-26-intel` |

Each build is checked before it is kept: the binary is for that processor only, needs no
macOS newer than 13.0, its signature verifies, and it loads nothing from outside macOS
and the app (no Homebrew libraries). The runners are macOS 26 because screencapturekit's
Metal bridge needs its SDK; what the app runs on is set by the deployment target, not the
runner.

It runs when the same things change as for the Linux packages, on every `v*` tag, and by
hand. The DMGs are kept as workflow artifacts. On a release tag they also go on the GitHub
release with `SHA256SUMS-macos` (see [Two ways in, one release](#two-ways-in-one-release)).
If that step failed, run it again on the tag:

```sh
gh workflow run macos-builds.yml --ref vX.Y.Z -f attach_to_release=true
```

Neither is signed with an Apple Developer ID
or notarized, so macOS refuses the first launch of a downloaded copy: open **System
Settings › Privacy & Security** and choose **Open Anyway** under the message about Raven,
once. There are no macOS updater artifacts either (`latest.json` has no macOS entry), so
people update by installing the new DMG.

### The release signing certificate

Builds of a `v*` tag are signed with Raven's own self-signed certificate, "Raven Release
Signing", when the repository has it; every other build is signed ad hoc. macOS keeps a
permission (microphone, camera, screen recording) for the certificate an app is signed
with, so a new version signed with the same one keeps the permissions people gave the last.
An ad hoc build is identified by the hash of its own code, so each version is asked again.
The certificate does not make Raven trusted: the first launch still needs **Open Anyway**.

Make it once, on a Mac, and keep it:

```sh
apps/desktop/scripts/macos-release-signing-certificate.sh ~/raven-release-signing
base64 -i ~/raven-release-signing/raven-release-signing.p12 | gh secret set MACOS_SIGNING_CERTIFICATE
gh secret set MACOS_SIGNING_CERTIFICATE_PASSWORD < ~/raven-release-signing/password.txt
```

- Keep the folder offline and backed up. Do not make a second one: a new certificate is a
  new identity, so everyone is asked for the permissions again.
- The certificate lasts ten years (`certificate.txt` has its expiry and fingerprint).
- The workflow imports it into a keychain of its own and gives Tauri only the identity's
  name. Do not set `APPLE_CERTIFICATE` instead: Tauri then imports the certificate itself
  and fails to find the identity, because it skips certificates macOS doesn't trust.
- Only release tags get the secret, so branch and pull request runs never see it. The
  workflow fails a tag build that is not signed by the certificate, but only when the
  secret is set: without it a tag build is signed ad hoc and passes.
- It is not in the login keychain. Local builds use "Raven Local Code Signing"
  (`scripts/macos-signing-identity.sh`), so an app built on a developer's Mac never
  inherits the permissions people gave a release.
- Switching to an Apple Developer ID later is also a new identity, and asks everyone once.

To build one locally, on a Mac, from `apps/desktop`:

```sh
bun run tauri build --target aarch64-apple-darwin --bundles app,dmg   # or x86_64-apple-darwin
```

An Intel build needs `nasm` (`brew install nasm`) for mozjpeg's SIMD code.

## The download page

`publish` also writes the download page at `https://updates.rvn.bluehour.cloud/`. It
links the Windows installer and the AppImage on the update host, and the Linux packages,
macOS apps and Android APK on the GitHub release, where the workflows attach them. Run
`github` and let the workflows finish before `publish`, so those links work as soon as the
page changes.

## Android builds

GitHub Actions (`.github/workflows/android-builds.yml`) builds the Android app,
`Raven_X.Y.Z_arm64.apk`, for arm64 phones on Android 8.0 (API 26) or later, on Ubuntu
with JDK 17, SDK platform 36, build tools 35.0.0 and NDK 27.2.12479018. The server a fresh
install signs in to is `https://mimir.rvn.bluehour.cloud` (the repository variable
`RAVEN_API_URL` overrides it); release builds refuse `http:`.

Each build is checked before it is kept: the signature verifies, the application id is
`app.raven.mobile`, and the only native code is arm64-v8a. It runs when the frontend or
the Rust crate changes, on every `v*` tag, and by hand. On a release tag the APK goes on
the GitHub release with `SHA256SUMS-android`. If that step failed, run it again on the
tag:

```sh
gh workflow run android-builds.yml --ref vX.Y.Z -f attach_to_release=true
```

There are no Android updater artifacts: `latest.json` has no Android entry, so people
update by installing the new APK over the old one, which Android allows only when both are
signed with the same key.

### The Android release key

Builds of a `v*` tag are signed with Raven's Android release key from the repository
secrets `ANDROID_RELEASE_KEYSTORE` (base64 of the PKCS12 keystore) and
`ANDROID_RELEASE_KEYSTORE_PASSWORD`; the key's alias is `raven`. Every other build is
signed with a throwaway key made in that run, only to check that signing works. A tag
build signed any other way fails.

The key was made on 2026-11-17 on the release PC and is kept in
`%USERPROFILE%\.raven\android\`: `raven-android-release.jks`, its password protected with
DPAPI in `raven-android-release.password.dpapi`, and its SHA-256 fingerprint in
`fingerprint.txt`. It is RSA 4096 and valid until 2054.

- Keep a backup of that folder, with the password, off this PC. If the key is lost,
  nobody can update the installed app: everyone has to uninstall it, losing its local
  data, and install a build signed with a new key.
- To read the password, in PowerShell:
  `Get-Content $env:USERPROFILE\.raven\android\raven-android-release.password.dpapi | ConvertTo-SecureString`
  and convert the secure string; DPAPI ties it to this Windows account.
- To set the secrets again: `gh secret set ANDROID_RELEASE_KEYSTORE --body <base64 of the .jks>`
  and `gh secret set ANDROID_RELEASE_KEYSTORE_PASSWORD --body <password>`.

To build one locally, see docs/development.md (Android).

## What a friend sees

Raven checks about ten seconds after it starts and every six hours. When a newer version
exists, "Update available" appears in the title bar and in Settings → Updates. Nothing is
downloaded until they press **Download**, and nothing restarts until they press **Restart
to update**. Raven refuses to restart during a call.

## When a release is bad

The usual fix is to ship the next version.

To stop a bad version spreading in the meantime, point `latest.json` back at an older one:

```powershell
.\release.ps1 repoint -Version 0.1.0
```

Raven only installs versions newer than the one it is running, so this downgrades nobody.
Someone already on the bad version reinstalls the older installer by hand; `repoint`
prints its links. The newest five versions are kept on the Raven host for this, plus
the live one and the one `latest.previous.json` names.

A published version never changes. If a build was wrong, bump the version.

## Making old versions update

When a server change breaks older clients, raise `RAVEN_MINIMUM_CLIENT_VERSION` in
`/srv/raven/.env` on the Raven host and recreate the `api` container
(`cd /srv/raven && docker compose up -d api`). Older clients then get
a "Raven needs an update" screen with the update controls, instead of failing in odd ways.
That is the only server-side update setting.

## Why it is safe

- Raven installs nothing unless its signature matches the public key built into the app
  (`apps/desktop/src-tauri/updater/raven-updater.key.pub`). A cut-off or altered download
  fails that check and is thrown away.
- Each signature is bound to its version (`tauri signer sign --app-version`), and the app
  sets `requireSignedVersion`: an update is refused unless `latest.json` announces exactly
  the version the installer was signed for. Whoever controls the update host cannot offer
  an older signed build under a newer number. `release.ps1` checks the signed version
  before anything is uploaded. Releases signed before this change carry no
  version, so an app that requires one will not install them; that only matters when
  repointing to one of them, which the updater refuses anyway as not newer.
- A failed check, download or install leaves the running version untouched. The app then
  offers the installer as a plain download.
- Installers are uploaded and hash-checked before `latest.json` moves, and `latest.json`
  is swapped by a rename, so a client never reads a half-published release.
- The signing key (`%USERPROFILE%\.raven\updater\raven-updater.key`, password in the
  DPAPI file beside it) never leaves this PC. The Raven host only stores files. If the key is lost,
  existing installs can no longer be updated and everyone reinstalls by hand, so keep a
  backup of that folder somewhere safe.

## One-time setup on the release PC

- The usual desktop build tools (see `development.md`), and `ssh raven` working (root login with your key).
- Docker inside the WSL distro (`Ubuntu` by default; `-WslDistro` picks another), with
  your user in the `docker` group:

  ```bash
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker $USER
  ```

  Then restart WSL (`wsl --shutdown`). If Docker Hub is unreachable, add a registry mirror
  to `/etc/docker/daemon.json`, as on Saye.

The Linux build runs in a pinned Ubuntu 22.04 image
(`infra/release/Dockerfile.linux-appimage`, with clang 21 from apt.llvm.org because
LiveKit's WebRTC needs 20 or newer), so the AppImage works on Ubuntu 22.04,
Debian 12 and anything newer. The first build takes a while; later ones reuse
`~/raven-build/cache` inside WSL.

Tauri's bundler cannot leave libraries out of the AppImage, so
`infra/release/finish-linux-appimage.sh` corrects the AppDir it leaves behind and packs
the AppImage again with the same linuxdeploy plugin:

- it removes the bundled `libwayland-*`, which has to match the host's libEGL and Mesa
  (with a bundled copy, WebKit on Mesa 26 fails with `EGL_BAD_PARAMETER` and the window
  stays empty);
- it moves GStreamer's core, GLib and what they share with system plugins to
  `usr/lib/gstreamer-core`, one folder per library, and adds `linux/raven-gstreamer.sh` to
  `AppRun`. At start that script takes each of them from the system when it has GStreamer,
  and from the AppImage otherwise, so the plugins people install work (current ones do not
  load into the bundled GLib 2.72). It runs `ldd` on the result first and falls back to the
  AppImage's own when something would not load. This relies on the builder being the oldest
  supported release: a library from the system is then never older than the bundled one;
- it adds `linux/raven-startup.sh` to `AppRun`, last. It runs `ldd` on Raven and WebKit's
  helper programs with the libraries chosen above, and when something is missing shows it
  with `raven-startup-window` (a small GTK program from `src-tauri/startup-window`, built by
  `build-linux-appimage.sh`), or with kdialog, zenity, xmessage or a notification where GTK
  doesn't load. A library the AppImage newly leaves to the system needs its package names in
  `raven_packages` there;
- it keeps X11 as the GTK backend but lets people choose with `RAVEN_GDK_BACKEND`
  (`RAVEN_GDK_BACKEND=wayland` for native Wayland);
- it makes `AppRun` resolve its own file, so it can be started through a symlink;
- it points `.DirIcon` at the icon inside the AppImage instead of a path in the build
  container.

## Rehearsing an update

To watch an update happen without publishing a real version, publish into a scratch
folder and point a debug build at it:

```powershell
.\release.ps1 build   -Version 0.1.1 -AllowDirty -Scratch test
.\release.ps1 publish -Version 0.1.1 -Scratch test
$env:RAVEN_UPDATE_ENDPOINT = "https://updates.rvn.bluehour.cloud/test/latest.json"
bun run tauri dev
```

Only debug builds read `RAVEN_UPDATE_ENDPOINT`. Delete
`/srv/raven/releases/test` on the Raven host afterwards.

## On the Raven host

Production runs on its own machine, SSH host `raven` (95.38.188.65), in `/srv/raven`.
The Compose file, edge config and firewall scripts are kept in `infra/raven/`.

- Compose service `releases` serves `/srv/raven/releases` read-only. `release.ps1` writes
  there as root over SSH.
- The `edge` service (nginx, `/srv/raven/edge-nginx.conf`) proxies `updates.rvn.bluehour.cloud`
  to it, and `mimir`, `admin` and `rtc` to the API, the dashboard and LiveKit.
- `latest.json` is served with `Cache-Control: no-cache`; versioned files are cacheable.
- Ports 80 and 443 are open only to ArvanCloud's CDN ranges, and 7881/tcp and
  50002-50100/udp to everyone. Calls use only 50002/udp. The rules are `raven-firewall.service`; see
  `infra/raven/firewall/`. Nothing listens on 443 until origin TLS is switched on (below).
- The edge takes the client's address from `X-Forwarded-For` only past ArvanCloud's
  ranges (nginx `set_real_ip_from`), and sends the API that one address, so a client
  cannot pick the address used for sign-in throttling and shown beside sessions. The
  ranges are copied into `edge-nginx.conf`; `raven-firewall-refresh` names any it finds
  missing there when ArvanCloud's list changes. After a deploy, check that the sessions
  list shows people's own addresses, not ArvanCloud's.
- The edge adds `Strict-Transport-Security` (one year, without subdomains),
  `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`.
- Profile pictures and chat images are files in `/srv/raven/media` (no object store).
- A nightly backup (04:41 UTC, 3 days) of the database and media is in `/srv/raven/backups`;
  see [Backups](#backups).
- The data as it was when Raven left Vala is in `/srv/raven/pre-migration/` (root only).

### Before the first release with files

1. Prepare a separate mounted disk for file backups and set `RAVEN_BACKUP_FILES_MIRROR`
   in `/etc/raven-backup.env` to an absolute directory on it, with an empty folder named
   `current` inside. Run the backup and verify
   a restore, including the mirror. Files have no backup without this setting.
2. Check free space on the media and mirror disks for stored files, deleted copies and
   growth. The API reserves 3072 MB by default.
3. Install the updated edge configuration, run `nginx -t`, and reload nginx.
4. Set the file size, free space and chunk size Compose variables if the documented
   defaults do not fit; recreate the API service.
5. Optionally compare transfer measurements with cubic and BBR under the same conditions
   before changing the host congestion control.

### Backups

`raven-backup.timer` runs `/srv/raven/backup-raven.sh` nightly. It dumps the database,
checks the dump with `pg_restore --list`, archives `/srv/raven/media` except `chat-files/`, checks the archive
with `tar -t`, and deletes backups older than 3 days. By default the backups stay
unencrypted on this machine (root only), which does not protect against losing the host.
Three optional steps, set in `/etc/raven-backup.env` (mode 600), change that:

```sh
# Keep one copy of the files people sent on another disk. Without it they have no backup.
# Create the folder "current" in it once, while that disk is mounted.
RAVEN_BACKUP_FILES_MIRROR=/mnt/raven-files-backup
# Encrypt each backup to these age public keys and remove the plaintext.
RAVEN_BACKUP_AGE_RECIPIENTS=/etc/raven-backup.recipients
# Copy the night's encrypted files to another machine with rsync over ssh.
RAVEN_BACKUP_OFFSITE=backup@offsite.example:/srv/raven-backups/
RAVEN_BACKUP_SSH="ssh -i /root/.ssh/raven-backup -o BatchMode=yes"
```

The file mirror contains unencrypted data: protect its disk and access separately. It keeps
one current copy and deleted or replaced files for 14 days. Missing or empty sources do
not change the mirror. The restore drill checks the archive, not the file mirror.

Encryption needs `apt install age`. Keep the matching private key off this host: anyone
with it can read every message in the backups. The off-site copy is refused unless
encryption is on. The script does not delete old copies off-site; the destination keeps
its own retention.

When the backup fails, `OnFailure=` starts `raven-alert@raven-backup.service`
(`raven-alert.sh`). It logs an error and writes `/srv/raven/backups/FAILED-<unit>` with
the unit's last log lines; delete that file once the cause is fixed. To be told
elsewhere, set `RAVEN_ALERT_COMMAND` in `/etc/raven-alert.env` to a command that reads the
message on stdin (a mail command, or a curl to a webhook you run). It sends the host name,
the unit and its log lines, never message content.

Restore drill: `/srv/raven/restore-check-raven.sh` restores the newest backup into a
throwaway Postgres container with no network, counts users, spaces and messages, reads
the media archive back, and removes what it made. With encrypted backups, bring the age
key for the drill: `RAVEN_BACKUP_AGE_IDENTITY=/path/to/key`. Run it after changing the
backup setup and from time to time; a backup that has never been restored is unproven.

Install or update these with:

```bash
install -m 755 backup-raven.sh raven-alert.sh restore-check-raven.sh /srv/raven/
install -m 644 raven-backup.service raven-backup.timer raven-alert@.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now raven-backup.timer
```

### Origin TLS

The CDN reaches the edge over plain HTTP, so traffic between an ArvanCloud PoP and this
host (sign-ins, session tokens, the admin password, chat) is unencrypted on that stretch.
`edge-nginx.conf` and `compose.yaml` carry the switch to HTTPS, commented out: an origin
certificate in `/srv/raven/tls/`, the `ssl_certificate` lines and a `listen 443 ssl;` per
server, the `443:443/tcp` port and the `tls` volume, then the origin protocol set to HTTPS
in the ArvanCloud panel. The steps are at the top of `edge-nginx.conf`. Port 80 can be
closed to the named hosts once traffic arrives on 443.

### Deploying the API and these services

Secrets are in `/srv/raven/.env` (mode 600):

```bash
ssh raven
cd /srv/raven && docker compose <command>
```

Back up the database before deploying an API image: the API applies its migrations when
it starts, and migrations may not be reversible (`systemctl start raven-backup.service`).
The images are loaded from a tarball (`docker save ... | ssh raven docker load`), not
built on the host. Load the new image, then `docker compose up -d api admin`, and verify
the API and update endpoints. Edge changes: edit `/srv/raven/edge-nginx.conf`, then
`docker compose exec edge nginx -t && docker compose exec edge nginx -s reload`.

## Vala

Vala (`prod-core-01`) runs a separate, empty Raven server for testing, at
`mimir.rvn.valapmis.com`, `rtc.rvn.valapmis.com` and `admin.rvn.valapmis.com`. It has no
updates host; releases are never published there.
