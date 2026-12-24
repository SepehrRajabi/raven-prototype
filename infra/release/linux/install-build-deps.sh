#!/usr/bin/env bash
# Installs what building Raven's desktop app needs, on the distro this runs on. Run as
# root (CI runs it inside the distro's container).
#
#   install-build-deps.sh
#
# Supported: Debian/Ubuntu (apt), Fedora and RHEL clones (dnf), openSUSE (zypper) and
# Arch (pacman). The RPM distros are asked for pkg-config names, so one list fits them
# all. Rust comes from rustup, into $CARGO_HOME (~/.cargo by default); build-package.sh
# brings the Tauri CLI, so CI can restore its build cache in between.
set -euo pipefail

rust_toolchain=${RUST_TOOLCHAIN:-1.96.0}
# LiveKit's WebRTC needs clang 20 or newer for its C++ code. Where the distro's own is older,
# this version is installed beside it. The key hash is the one in Dockerfile.linux-appimage.
llvm_version=21
llvm_key_sha256=8b2a587ffd672c4687e7581dad4b2f6c1bb2ad6b480cd9771ba2ff48e0b8c75d

# shellcheck disable=SC1091
. /etc/os-release
family=" ${ID:-} ${ID_LIKE:-} "

# Native libraries the Rust build links against (webkit2gtk-sys, gtk-sys, alsa-sys,
# libdbus-sys through tao, webrtc-sys) and the tray library the Tauri CLI looks for
# when it writes the package's dependencies.
rpm_libs=(
  'pkgconfig(webkit2gtk-4.1)'
  'pkgconfig(gtk+-3.0)'
  'pkgconfig(alsa)'
  'pkgconfig(dbus-1)'
  'pkgconfig(librsvg-2.0)'
  'pkgconfig(glib-2.0)'
)

case "$family" in
  *" debian "* | *" ubuntu "*)
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends \
      build-essential ca-certificates clang curl file git libclang-dev nasm pkg-config \
      libasound2-dev libayatana-appindicator3-dev libdbus-1-dev libgtk-3-dev \
      librsvg2-dev libwebkit2gtk-4.1-dev
    if [ "$(clang++ -dumpversion | cut -d. -f1)" -lt 20 ]; then
      curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
        https://apt.llvm.org/llvm-snapshot.gpg.key -o /usr/share/keyrings/llvm.asc
      echo "$llvm_key_sha256  /usr/share/keyrings/llvm.asc" | sha256sum --check --strict -
      echo "deb [signed-by=/usr/share/keyrings/llvm.asc] https://apt.llvm.org/$VERSION_CODENAME/ llvm-toolchain-$VERSION_CODENAME-$llvm_version main" \
        >/etc/apt/sources.list.d/llvm.list
      apt-get update
      apt-get install -y --no-install-recommends "clang-$llvm_version"
      # webrtc-sys looks for `clang++`; nothing else in the build does.
      ln -sf "/usr/bin/clang++-$llvm_version" /usr/local/bin/clang++
    fi
    ;;

  *" fedora "* | *" rhel "* | *" centos "*)
    if [ "${ID}" != fedora ]; then
      # RHEL clones keep the -devel packages in CRB and nasm/the tray library in EPEL.
      dnf install -y dnf-plugins-core epel-release
      dnf config-manager --set-enabled crb
    fi
    dnf install -y \
      clang clang-devel curl file findutils gcc gcc-c++ git make nasm pkg-config \
      "${rpm_libs[@]}"
    dnf install -y 'pkgconfig(ayatana-appindicator3-0.1)' ||
      dnf install -y 'pkgconfig(appindicator3-0.1)'
    ;;

  *" suse "* | *" opensuse "*)
    zypper --non-interactive refresh
    zypper --non-interactive install --no-recommends \
      "clang$llvm_version" "clang$llvm_version-devel" curl file findutils gcc gcc-c++ git gzip linux-glibc-devel make \
      nasm pkg-config tar \
      "${rpm_libs[@]}"
    zypper --non-interactive install --no-recommends 'pkgconfig(ayatana-appindicator3-0.1)' ||
      zypper --non-interactive install --no-recommends 'pkgconfig(appindicator3-0.1)'
    ;;

  *" arch "*)
    pacman -Syu --noconfirm --needed \
      alsa-lib base-devel clang curl dbus file git gtk3 libayatana-appindicator \
      librsvg linux-api-headers nasm webkit2gtk-4.1
    ;;

  *)
    echo "install-build-deps.sh does not know this distro (ID=${ID:-?}, ID_LIKE=${ID_LIKE:-?})." >&2
    exit 2
    ;;
esac

export CARGO_HOME=${CARGO_HOME:-$HOME/.cargo}
export RUSTUP_HOME=${RUSTUP_HOME:-$HOME/.rustup}
export PATH="$CARGO_HOME/bin:$PATH"
if ! command -v rustup >/dev/null; then
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error https://sh.rustup.rs |
    sh -s -- -y --no-modify-path --profile minimal --default-toolchain none
fi
rustup toolchain install "$rust_toolchain" --profile minimal
rustup default "$rust_toolchain"
