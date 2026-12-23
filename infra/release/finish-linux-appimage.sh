#!/usr/bin/env bash
# Corrects the AppDir Tauri's AppImage bundler leaves behind, then packs the AppImage again
# with the same linuxdeploy output plugin the bundler used. Runs inside the Linux builder
# image, after `cargo tauri build --bundles appimage` (build-linux-appimage.sh calls it).
#
#   finish-linux-appimage.sh <bundle/appimage directory> <linuxdeploy tools directory> <raven-startup-window>
set -euo pipefail

bundle=${1:?bundle directory is required}
tools=${2:?tools directory is required}
startup_window=${3:?the built raven-startup-window is required}
appdir="$bundle/Raven.AppDir"
plugin="$tools/linuxdeploy-plugin-appimage.AppImage"
test -d "$appdir"
test -x "$startup_window"
test -x "$plugin"

mapfile -t built < <(find "$bundle" -maxdepth 1 -type f -name '*.AppImage' -print)
if [ "${#built[@]}" -ne 1 ]; then
  echo "expected exactly one AppImage in $bundle, found ${#built[@]}" >&2
  exit 1
fi
appimage=${built[0]}

# libwayland has to match the host's libEGL and Mesa. Bundled copies are loaded ahead of
# the host's, and on newer Mesa WebKit then fails to create its EGL display and the window
# stays empty. Every system that can run GTK 3 already has libwayland.
rm -f "$appdir"/usr/lib/libwayland-*.so*
if compgen -G "$appdir/usr/lib/libwayland-*" >/dev/null; then
  echo "libwayland is still in the AppDir" >&2
  exit 1
fi

# GStreamer's core and what it shares with system plugins go into a folder per library, so
# the hook can take each one from the system or from here (see raven-gstreamer.sh).
core="$appdir/usr/lib/gstreamer-core"
mkdir -p "$core"
for name in 'libgst*-1.0' 'libglib-2.0' 'libgobject-2.0' 'libgio-2.0' 'libgmodule-2.0' 'libgthread-2.0' \
  libblkid libbz2 libcap libdbus-1 libdw libelf libffi libgcrypt libgudev-1.0 liblz4 liblzma \
  libmount liborc-0.4 libpcre2-8 libselinux libsystemd libudev libunwind libzstd; do
  for file in "$appdir"/usr/lib/$name.so.*; do
    [ -e "$file" ] || continue
    soname=$(basename "$file")
    # Only names the loader looks for; the versioned files behind them are not needed.
    [ "$(objdump -p "$file" | awk '$1 == "SONAME" { print $2 }')" = "$soname" ] || continue
    mkdir -p "$core/$soname"
    cp -L --remove-destination "$file" "$core/$soname/$soname"
  done
  rm -f "$appdir"/usr/lib/$name.so*
done
test -f "$core/libgstreamer-1.0.so.0/libgstreamer-1.0.so.0"
test -f "$core/libglib-2.0.so.0/libglib-2.0.so.0"
here=$(cd "$(dirname "$0")" && pwd)
install -m 0644 "$here/linux/raven-gstreamer.sh" "$appdir/apprun-hooks/raven-gstreamer.sh"
if ! grep -qF 'apprun-hooks/"raven-gstreamer.sh"' "$appdir/AppRun"; then
  sed -i 's|^source "$this_dir"/apprun-hooks/"linuxdeploy-plugin-gtk.sh"$|&\nsource "$this_dir"/apprun-hooks/"raven-gstreamer.sh"|' "$appdir/AppRun"
fi
grep -qF 'apprun-hooks/"raven-gstreamer.sh"' "$appdir/AppRun"

# Checks that Raven can start here, and says what is missing when it can't. Last, because it
# looks at the libraries the hook above chose.
install -m 0644 "$here/linux/raven-startup.sh" "$appdir/apprun-hooks/raven-startup.sh"
install -D -m 0755 "$startup_window" "$appdir/usr/lib/raven/raven-startup-window"
if ! grep -qF 'apprun-hooks/"raven-startup.sh"' "$appdir/AppRun"; then
  sed -i 's|^source "$this_dir"/apprun-hooks/"raven-gstreamer.sh"$|&\nsource "$this_dir"/apprun-hooks/"raven-startup.sh"|' "$appdir/AppRun"
fi
grep -qF 'apprun-hooks/"raven-startup.sh"' "$appdir/AppRun"

# The gtk plugin forces X11 (tauri-apps/tauri#8541). Keep that default, and let people who
# want native Wayland ask for it with RAVEN_GDK_BACKEND=wayland.
hook="$appdir/apprun-hooks/linuxdeploy-plugin-gtk.sh"
sed -i 's|^export GDK_BACKEND=x11 .*$|export GDK_BACKEND="${RAVEN_GDK_BACKEND:-x11}" # X11 unless asked otherwise, see tauri-apps/tauri#8541|' "$hook"
grep -qxF 'export GDK_BACKEND="${RAVEN_GDK_BACKEND:-x11}" # X11 unless asked otherwise, see tauri-apps/tauri#8541' "$hook"

# linuxdeploy's AppRun resolves the directory of the link it was started through, so a
# symlink to it (~/.local/bin/raven) could not find the hooks. Resolve the file itself.
sed -i 's|^this_dir="$(readlink -f "$(dirname "$0")")"$|this_dir="$(dirname "$(readlink -f "$0")")"|' "$appdir/AppRun"
grep -qxF 'this_dir="$(dirname "$(readlink -f "$0")")"' "$appdir/AppRun"

# The bundler points .DirIcon at an absolute path inside the build container.
test -f "$appdir/Raven.png"
ln -sfn Raven.png "$appdir/.DirIcon"

rm -f "$appimage"
OUTPUT="$appimage" ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$plugin" --appdir "$appdir"
test -x "$appimage"
