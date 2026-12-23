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

The AppImage carries GStreamer's core library, because WebKit does not start without it, but no plugins. When your system has GStreamer, Raven uses the system's core, plugins and GLib instead. If Raven itself misbehaves with them, start it with `RAVEN_GSTREAMER=bundled` to keep to the libraries in the AppImage; GIFs and video stickers then stay still. The `.deb` and `.rpm` packages always use the system's GStreamer.
