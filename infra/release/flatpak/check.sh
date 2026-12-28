#!/usr/bin/env bash
# Installs a Raven .flatpak and checks, inside its sandbox, that what Raven loads is there:
# the libraries the binary names, the ones it opens while running, and the GStreamer and
# PipeWire tools behind GIFs, screen sharing and sharing the computer's sound.
#
#   check.sh Raven_<version>_x86_64.flatpak
set -euo pipefail

bundle=${1:?the .flatpak to check is required}

flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user -y --noninteractive "$bundle"

# A container has no session; flatpak run wants a runtime directory.
if [ -z "${XDG_RUNTIME_DIR:-}" ]; then
  XDG_RUNTIME_DIR=$(mktemp -d)
  export XDG_RUNTIME_DIR
fi

# shellcheck disable=SC2016 # expanded inside the sandbox
flatpak run --command=bash app.raven.desktop -c '
  set -u
  failed=0

  if ! ldd /app/bin/raven-desktop > /tmp/ldd.txt 2>&1; then
    cat /tmp/ldd.txt
    exit 1
  fi
  if grep "not found" /tmp/ldd.txt; then
    failed=1
  else
    echo "All $(wc -l < /tmp/ldd.txt) shared libraries resolve."
  fi

  # Opened while running, so ldd does not list them. libEGL and libGL come with the
  # runtime'"'"'s GL extension. The loader itself is asked: it says so on stderr when it
  # can'"'"'t preload a library, or one that library needs.
  for lib in libayatana-appindicator3.so.1 libEGL.so.1 libGL.so.1 libgstreamer-1.0.so.0; do
    if problem=$(LD_PRELOAD=$lib /usr/bin/true 2>&1) && [ -z "$problem" ]; then
      echo "ok       $lib"
    else
      echo "MISSING  $lib: $problem"
      failed=1
    fi
  done

  for tool in gst-launch-1.0 gst-inspect-1.0 pw-record pw-dump; do
    if command -v "$tool" > /dev/null; then echo "ok       $tool"; else echo "MISSING  $tool"; failed=1; fi
  done

  # GIFs and video stickers (WebM), and screen sharing (pipewiresrc).
  if command -v gst-inspect-1.0 > /dev/null; then
    for element in playbin appsink videoconvert audioconvert matroskademux vp9dec autoaudiosink pipewiresrc; do
      if gst-inspect-1.0 --exists "$element"; then echo "ok       $element"; else echo "MISSING  $element"; failed=1; fi
    done
  fi

  exit "$failed"
'
