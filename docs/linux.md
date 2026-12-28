# Raven on Linux

What Raven needs from your system, how it tells you when something is missing, and how to fix it.

## When Raven can't start

From 0.1.13 the AppImage checks your system before it starts. If something Raven can't run without is missing, a window names it, gives the command that installs it on your distribution, and has **Try again**, which checks once more and then starts Raven. The same text goes to the terminal and to `~/.local/share/app.raven.desktop/logs/startup.log`. Nothing is sent anywhere.

| Raven says | Cause | What to do |
| --- | --- | --- |
| This system doesn't have `libEGL.so.1` (or another library) | The AppImage uses your system's graphics, X11, Wayland, sound and font libraries, and one is not installed | Run the command in the window |
| Raven needs version 2.35 or newer of the C library | The distribution is older than Ubuntu 22.04 or Debian 12 | Upgrade the distribution |
| Libraries on this system don't fit together with the ones Raven brings | A version conflict; the window shows what the loader said | Update your system. If it stays, report it with that text |
| Raven can't open a window | There is no desktop session, or it refused Raven | Start Raven from a terminal inside your desktop session |
| Raven can't draw its window | WebKitGTK, which draws the window, could not use the graphics card; the window shows WebKitGTK's own words | Choose **Start with software drawing**. Updating Mesa or the NVIDIA driver may fix the cause |
| Raven is taking too long to open | The page has not loaded after 20 seconds | Wait, try again, or start with software drawing |

The first three come from the AppImage. The `.deb` and `.rpm` packages have your package manager install what Raven needs, so they start with the fourth.

**Software drawing** draws Raven without the graphics card, which uses more of the processor. Raven remembers the choice; turn it off under Settings › System check.

If neither a window nor a terminal message appears, start the AppImage from a terminal. "Cannot mount AppImage, please check your FUSE setup" comes from the AppImage format itself, before any of Raven runs: install your distribution's `fuse3` package, or start Raven with `APPIMAGE_EXTRACT_AND_RUN=1`.

## When Raven starts but something doesn't work

**Settings › System check** lists what Raven uses from your system: the web view, display, graphics, GStreamer, the screen-sharing portal, PipeWire's tools, sound devices and the password store. For each it says whether it works, what you can't do without it and how to fix it. **Copy report** copies that as text for a bug report; it names parts of your system, not you or your server. Raven checks when you open the page or choose **Check again**, not in the background.

## GStreamer

Raven's window plays video through GStreamer, a media library that comes from your distribution. **Raven does not include it.** The rest of this page says how to tell whether you need to install it, how to install it, and what happens without it.

### Do you need to install it?

Raven starts, and calls, messages, pictures and animated stickers in other formats work without it. You need GStreamer's plugins for:

- **GIFs and video stickers**, which are WebM video;
- **sharing your screen**, which also needs the PipeWire plugin.

Many desktops install the plugins with something else. To check, run this in a terminal:

```bash
for e in playbin appsink videoconvert audioconvert matroskademux vp9dec autoaudiosink; do
  gst-inspect-1.0 --exists "$e" && echo "ok       $e" || echo "MISSING  $e"
done
```

If every line says `ok`, you have what GIFs and video stickers need. If the terminal says `gst-inspect-1.0: command not found`, either GStreamer or only its tools are not installed; the commands below install both. For sharing your screen, check `gst-inspect-1.0 --exists pipewiresrc && echo ok` too.

### Install it

| Distribution | For GIFs and video stickers | Also for sharing your screen |
| --- | --- | --- |
| Arch, Manjaro, EndeavourOS | `sudo pacman -S gst-plugins-base gst-plugins-good` | `sudo pacman -S gst-plugin-pipewire` |
| Debian, Ubuntu, Mint | `sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good` | `sudo apt install gstreamer1.0-pipewire gstreamer1.0-tools` |
| Fedora | `sudo dnf install gstreamer1-plugins-base gstreamer1-plugins-good` | `sudo dnf install pipewire-gstreamer` |
| openSUSE | `sudo zypper install gstreamer-plugins-base gstreamer-plugins-good` | `sudo zypper install gstreamer-plugin-pipewire gstreamer-utils` |
| Void | `sudo xbps-install -S gst-plugins-base1 gst-plugins-good1` | `sudo xbps-install -S gstreamer1-pipewire` |
| Gentoo | `sudo emerge media-libs/gst-plugins-base media-libs/gst-plugins-good media-plugins/gst-plugins-vpx` | PipeWire with the `gstreamer` USE flag |

On another distribution, install GStreamer 1.x with its "base" and "good" plugin sets. Then **restart Raven**: it looks for plugins once per run.

### What you see without it

**From Raven 0.1.13**, GIFs and video stickers show a still picture. The first time one would have moved, Raven says so and names the cause; "Details" lists what is missing and the command for your distribution. The same goes to the terminal Raven was started from:

```text
[raven] GIFs and video stickers stay still: GStreamer is installed without some plugins. Missing GStreamer elements: matroskademux, vp9dec, autoaudiosink. See docs/linux.md.
```

**Up to Raven 0.1.12**, opening a conversation with a GIF or a video sticker froze the window, with this in the terminal:

```text
GStreamer element autoaudiosink not found. Please install it
(WebKitWebProcess:8971): GLib-GObject-WARNING **: invalid (NULL) pointer instance
(WebKitWebProcess:8971): GLib-GObject-CRITICAL **: g_signal_connect_data: assertion 'G_TYPE_CHECK_INSTANCE (instance)' failed
```

In the AppImage this happened even with GStreamer installed, because those versions could not use the system's plugins. There, installing GStreamer does not help; update Raven.

### Causes

| Raven says | Cause | What to do |
| --- | --- | --- |
| GStreamer isn't installed on this system | The AppImage found no `libgstreamer-1.0.so.0` | Install it with the command above |
| GStreamer is installed, but it has no … | The "base" or "good" plugin set is not installed | Install it with the command above |
| The GStreamer on this system doesn't load together with the libraries in Raven's AppImage | A library version conflict; "Details" shows what the loader said | Update your system. If it stays, report it with that text |
| Raven was started with `RAVEN_GSTREAMER=bundled` | That setting keeps the AppImage to its own libraries, which have no plugins | Start Raven without it |
| GStreamer has every part it needs, but the web view says it can't play WebM | WebKitGTK and GStreamer disagree | Update both |

If a plugin is installed and Raven still calls it missing, GStreamer may have failed to load it. `gst-inspect-1.0 -b` lists those; deleting `~/.cache/gstreamer-1.0` makes GStreamer look at them again.

### The AppImage

The AppImage carries GStreamer's core library, because WebKit does not start without it, but no plugins. When your system has GStreamer, Raven uses the system's core, plugins and GLib instead. If Raven itself misbehaves with them, start it with `RAVEN_GSTREAMER=bundled` to keep to the libraries in the AppImage; GIFs and video stickers then stay still. The `.deb` and `.rpm` packages always use the system's GStreamer. The Flatpak brings its own, with the plugins Raven needs, so there is nothing to install.

## Flatpak

The `.flatpak` on each GitHub release is the same program as the `.deb`, run on Flathub's GNOME runtime. The runtime brings WebKitGTK, GTK, GStreamer with its plugins, PipeWire's tools and the graphics libraries, so nothing has to match the libraries on your system, and nothing needs installing apart from Flatpak itself.

Install it from the downloaded file. The runtime comes from Flathub, which has to be added once:

```bash
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user Raven_X.Y.Z_x86_64.flatpak
```

**Updates.** Raven installed this way does not update itself. It still says when a new version is out, and **Settings › Updates** leads to the releases page with the new `.flatpak`; install it the same way. `flatpak update` keeps the runtime up to date, but not Raven itself, because a file installed by hand has no repository to update from.

### What works differently

- **What you're using** is not available. Flatpak starts Raven in a sandbox that shows it only its own programs, so Raven can't see which apps are open. Settings › Status says so.
- **The window goes through X11**, as with the AppImage: XWayland on a Wayland desktop, because push to talk and the media hotkeys need X11. For native Wayland: `flatpak override --user --socket=wayland --env=GDK_BACKEND=wayland app.raven.desktop`. Wayland doesn't let apps grab keys for the whole desktop, so push to talk and the media hotkeys may then stop working.
- **NVIDIA's driver** reaches the sandbox as a Flatpak extension, `org.freedesktop.Platform.GL.nvidia-<version>`, which has to match the driver version exactly. `flatpak update` installs it. Right after a driver update, until Flathub has the matching extension, Raven draws without the graphics card or does not start.
- **Pasting a file** copied in your file manager works only for files in Downloads, the one folder the sandbox can read. Pick the file with the message box's button instead: the file picker lets Raven read the file you choose.
- **Settings › System check** names the system around the Flatpak. The screen-sharing portal and the password store are still the system's: install them as the page says. GStreamer and PipeWire's tools come with the Flatpak; if the page says one is missing, run `flatpak update`, install the newest `.flatpak`, and report it if that doesn't help.

### What it may use

Flatpak shows these permissions before installing. Each is for:

| Permission | What Raven uses it for |
| --- | --- |
| Network | Your Raven server, calls, link previews you turned on |
| X11 | The window, push to talk and the media hotkeys |
| PulseAudio | Microphone and speakers |
| All devices | Cameras and the graphics card |
| PipeWire (`xdg-run/pipewire-0`) | Sharing what your computer plays |
| `org.kde.StatusNotifierWatcher`, `xdg-run/tray-icon` | The tray icon |
| `org.freedesktop.Notifications` | Notifications |
| `org.freedesktop.secrets` | Keeping your sign-in in the system's password store |
| Downloads folder (`xdg-download`) | Saving files you download from chat |
| `org.freedesktop.FileManager1` | "Show in folder" for a downloaded file |

Outside Downloads, Raven reaches files only through the system's file picker, which lets it read or write the file you pick and nothing else.
