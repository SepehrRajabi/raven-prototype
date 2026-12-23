# Sourced by the AppImage's AppRun, last. Checks that Raven can start on this system, and
# says exactly what is missing when it can't.
#
# The AppImage carries WebKitGTK, GTK and most of what they need. What has to match the
# system is left to the system: graphics (EGL, GL, GBM), X11, Wayland, sound, fonts and the
# C library. If one is missing the loader refuses Raven before any of its own code runs, and
# from an app menu nothing would happen at all, so this has to be a script.
#
# The answer is shown in a window (raven-startup-window, which needs only GTK), or with
# whatever this system has when even that does not load, and always goes to the terminal and
# to startup.log. "Try again" checks again. Nothing is sent anywhere.

raven_log="${XDG_DATA_HOME:-$HOME/.local/share}/app.raven.desktop/logs/startup.log"

# The family of this distribution: what its packages are called.
raven_family() {
    local ID="" ID_LIKE="" id
    [ ! -r /etc/os-release ] || eval "$(grep -E '^(ID|ID_LIKE)=' /etc/os-release)"
    for id in $ID $ID_LIKE; do
        case "$id" in
            arch|debian|fedora|void|gentoo) echo "$id"; return ;;
            ubuntu) echo debian; return ;;
            rhel|centos) echo fedora; return ;;
            suse|opensuse*) echo suse; return ;;
        esac
    done
}

# The packages that hold a library, for arch, debian, fedora, suse, void and gentoo.
raven_packages() {
    case "$1" in
        libEGL.so*|libGL.so*|libGLESv2.so*) set -- "libglvnd mesa" "libegl1 libgl1 libgles2 libgl1-mesa-dri" "libglvnd-egl libglvnd-glx libglvnd-gles mesa-dri-drivers" "libglvnd Mesa-dri" "libglvnd mesa-dri" "media-libs/libglvnd media-libs/mesa" ;;
        libgbm.so*) set -- mesa libgbm1 mesa-libgbm libgbm1 libgbm media-libs/mesa ;;
        libdrm.so*) set -- libdrm libdrm2 libdrm libdrm2 libdrm x11-libs/libdrm ;;
        libasound.so*) set -- alsa-lib libasound2 alsa-lib libasound2 alsa-lib media-libs/alsa-lib ;;
        libX11-xcb.so*) set -- libx11 libx11-xcb1 libX11-xcb libX11-xcb1 libX11 x11-libs/libX11 ;;
        libX11.so*) set -- libx11 libx11-6 libX11 libX11-6 libX11 x11-libs/libX11 ;;
        libxcb.so*) set -- libxcb libxcb1 libxcb libxcb1 libxcb x11-libs/libxcb ;;
        libwayland-egl.so*) set -- wayland libwayland-egl1 libwayland-egl libwayland-egl1 wayland dev-libs/wayland ;;
        libwayland-client.so*) set -- wayland libwayland-client0 libwayland-client libwayland-client0 wayland dev-libs/wayland ;;
        libwayland-cursor.so*) set -- wayland libwayland-cursor0 libwayland-cursor libwayland-cursor0 wayland dev-libs/wayland ;;
        libwayland-server.so*) set -- wayland libwayland-server0 libwayland-server libwayland-server0 wayland dev-libs/wayland ;;
        libfontconfig.so*) set -- fontconfig libfontconfig1 fontconfig libfontconfig1 fontconfig media-libs/fontconfig ;;
        libfreetype.so*) set -- freetype2 libfreetype6 freetype libfreetype6 freetype media-libs/freetype ;;
        libfribidi.so*) set -- fribidi libfribidi0 fribidi libfribidi0 fribidi dev-libs/fribidi ;;
        libharfbuzz.so*) set -- harfbuzz libharfbuzz0b harfbuzz libharfbuzz0 harfbuzz media-libs/harfbuzz ;;
        libexpat.so*) set -- expat libexpat1 expat libexpat1 expat dev-libs/expat ;;
        libz.so*) set -- zlib zlib1g zlib-ng-compat libz1 zlib virtual/zlib ;;
        libstdc++.so*) set -- gcc-libs libstdc++6 libstdc++ libstdc++6 libstdc++ sys-devel/gcc ;;
        libgcc_s.so*) set -- gcc-libs libgcc-s1 libgcc libgcc_s1 libgcc sys-devel/gcc ;;
        libgmp.so*) set -- gmp libgmp10 gmp libgmp10 gmp dev-libs/gmp ;;
        libgpg-error.so*) set -- libgpg-error libgpg-error0 libgpg-error libgpg-error0 libgpg-error dev-libs/libgpg-error ;;
        libcom_err.so*) set -- e2fsprogs libcom-err2 libcom_err libcom_err2 e2fsprogs-libs sys-fs/e2fsprogs ;;
        *) return 0 ;;
    esac
    case "$raven_family" in
        arch) echo "$1" ;; debian) echo "$2" ;; fedora) echo "$3" ;;
        suse) echo "$4" ;; void) echo "$5" ;; gentoo) echo "$6" ;;
    esac
}

raven_install_command() {
    local library package packages=""
    for library in "$@"; do
        for package in $(raven_packages "$library"); do
            # Debian 13 and Ubuntu 24.04 renamed it.
            if [ "$package" = libasound2 ] && apt-cache show libasound2t64 >/dev/null 2>&1; then package=libasound2t64; fi
            case " $packages " in *" $package "*) ;; *) packages="$packages $package" ;; esac
        done
    done
    packages=${packages# }
    [ -n "$packages" ] || return 0
    case "$raven_family" in
        arch) echo "sudo pacman -S --needed $packages" ;;
        debian) echo "sudo apt install $packages" ;;
        fedora) echo "sudo dnf install $packages" ;;
        suse) echo "sudo zypper install $packages" ;;
        void) echo "sudo xbps-install -S $packages" ;;
        gentoo) echo "sudo emerge $packages" ;;
    esac
}

# Tells the person, and succeeds when they want to try again.
raven_tell() {
    local title=$1 cause=$2 fix=$3 command=$4 detail=$5 text status=0
    text=$(printf '%s\n' "$title" "$cause" "$fix" "$command" "$detail" | grep -v '^$')
    printf '[raven] %s\n' "$text" >&2
    mkdir -p "${raven_log%/*}" 2>/dev/null && printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$text" >>"$raven_log" 2>/dev/null || true
    [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 1

    # "x11,wayland" tries one after the other: this window needs neither in particular.
    GDK_BACKEND="x11,wayland" LD_LIBRARY_PATH="$raven_library_path" "$this_dir/usr/lib/raven/raven-startup-window" \
        title="$title" cause="$cause" fix="$fix" command="$command" detail="$detail" 2>/dev/null || status=$?
    case $status in 10) return 0 ;; 11) return 1 ;; esac

    # GTK did not load either. These come from the system, so they get the system's libraries.
    text=$(printf '%s\n\n' "$cause" "$fix" "$command" "$detail" | sed -e '/./,$!d')
    status=0
    (
        unset LD_LIBRARY_PATH GTK_PATH GTK_EXE_PREFIX GTK_DATA_PREFIX GTK_IM_MODULE_FILE GTK_THEME GDK_PIXBUF_MODULE_FILE GDK_BACKEND GSETTINGS_SCHEMA_DIR
        if command -v kdialog >/dev/null; then
            kdialog --title "$title" --yes-label "Try again" --no-label "Close" --yesno "$text"
        elif command -v zenity >/dev/null; then
            zenity --question --no-markup --width=520 --title="$title" --ok-label="Try again" --cancel-label="Close" --text="$text"
        elif command -v xmessage >/dev/null; then
            xmessage -center -title "$title" -buttons "Try again:0,Close:1" "$text"
        else
            command -v notify-send >/dev/null && notify-send --app-name=Raven --urgency=critical "$title" "$text"
            false
        fi
    ) >/dev/null 2>&1 || status=$?
    return "$status"
}

# Sets title, cause, fix, command and detail, and succeeds, when something stops Raven.
raven_find_problem() {
    local helpers="$this_dir/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1" output libraries version has
    title="Raven can’t start"; cause=""; fix=""; command=""; detail=""

    for output in "$this_dir/usr/bin/raven-desktop" "$helpers/WebKitWebProcess" "$helpers/WebKitNetworkProcess"; do
        if [ ! -x "$output" ]; then
            cause="Raven’s own files are incomplete: ${output#"$this_dir/"} is missing or can’t be run."
            fix="Download the AppImage again. If you unpacked it, unpack it into an empty folder."
            return 0
        fi
    done

    # libEGL and libGL are opened while running, so the programs do not name them.
    output=$(LC_ALL=C LD_LIBRARY_PATH="$raven_library_path" ldd "$this_dir/usr/bin/raven-desktop" "$helpers/WebKitWebProcess" "$helpers/WebKitNetworkProcess" 2>&1) || true
    for version in libEGL.so.1 libGL.so.1; do
        raven_find_library "$version"
        [ -n "$found" ] || output="$output"$'\n'"$version => not found"
    done

    version=$(grep -oE "GLIBC_[0-9.]+' not found" <<<"$output" | grep -oE '[0-9.]+' | sort -V | tail -n 1) || true
    if [ -n "$version" ]; then
        has=$(getconf GNU_LIBC_VERSION 2>/dev/null) || true
        cause="Raven needs version $version or newer of the C library (glibc), and this system has ${has#glibc }."
        fix="Raven runs on Ubuntu 22.04, Debian 12 and newer. The C library comes with the distribution, so upgrading the distribution is the way to get a newer one."
        detail=$(grep -F "GLIBC_$version" <<<"$output" | sed -E 's/^[^:]+: ([^:]+: version )/\1/; s/^[[:space:]]+//' | sort -u)
        return 0
    fi

    libraries=$(sed -nE 's/^[[:space:]]*([^[:space:]]+) => not found.*/\1/p' <<<"$output" | sort -u)
    if [ -n "$libraries" ]; then
        if [ "$(wc -l <<<"$libraries")" -le 4 ]; then
            cause="This system doesn’t have $(raven_list $libraries), which Raven needs to $(raven_purpose $libraries)."
        else
            cause="This system doesn’t have $(wc -l <<<"$libraries") libraries Raven needs to $(raven_purpose $libraries)."
            detail="Not found: $(raven_list $libraries)"
        fi
        command=$(raven_install_command $libraries)
        if [ -n "$command" ]; then
            fix="Install what is missing with this command, then choose “Try again”."
        else
            fix="Install the packages of your distribution that hold these libraries, then choose “Try again”."
        fi
        return 0
    fi

    detail=$(grep -E "not found|error while loading|cannot open" <<<"$output" | sort -u) || true
    if [ -n "$detail" ]; then
        cause="Libraries on this system don’t fit together with the ones Raven brings."
        fix="Update your system, then choose “Try again”. If it stays, report it with the text below."
        return 0
    fi
    return 1
}

raven_list() {
    local last=${!#}
    [ $# -gt 1 ] || { echo "$1"; return; }
    set -- "${@:1:$#-1}"
    local all
    all=$(printf '%s, ' "$@")
    echo "${all%, } and $last"
}

raven_purpose() {
    local library all=""
    for library in "$@"; do
        case "$library" in
            libEGL*|libGL*|libgbm*|libdrm*) all="$all draw" ;;
            libX11*|libxcb*|libwayland*) all="$all open" ;;
            libasound*) all="$all sound" ;;
            libfont*|libfree*|libfribidi*|libharfbuzz*) all="$all text" ;;
            *) all="$all run" ;;
        esac
    done
    case "$all" in
        *run*|*" draw"*" open"*|*" open"*" draw"*|*" draw"*" text"*|*" text"*" draw"*|*" open"*" text"*|*" text"*" open"*) echo "open its window" ;;
        *draw*) echo "draw its window" ;;
        *open*) echo "open its window" ;;
        *text*) echo "show text" ;;
        *) echo "play and record sound" ;;
    esac
}

raven_startup() {
    local title cause fix command detail found raven_family raven_library_path
    local -A raven_libraries=()
    # As AppRun.wrapped will set it. Until Raven starts it is kept from the system's own
    # tools, which must not load the AppImage's libraries.
    local chosen=${LD_LIBRARY_PATH:-}
    raven_library_path="$this_dir/usr/lib:$this_dir/usr/lib/x86_64-linux-gnu${chosen:+:$chosen}"
    unset LD_LIBRARY_PATH
    raven_family=$(raven_family)
    while raven_find_problem; do
        raven_tell "$title" "$cause" "$fix" "$command" "$detail" || exit 1
    done

    # X11 is the default, but not every Wayland desktop runs XWayland. A window through
    # native Wayland is better than none.
    if [ -z "${RAVEN_GDK_BACKEND:-}" ] && [ -z "${DISPLAY:-}" ] && [ -n "${WAYLAND_DISPLAY:-}" ]; then
        echo "[raven] XWayland is not running, so Raven uses native Wayland." >&2
        export GDK_BACKEND=wayland
    fi
    [ -z "$chosen" ] || export LD_LIBRARY_PATH="$chosen"
    # What "Try again" inside Raven starts, so these checks run again.
    export RAVEN_APPRUN="$this_dir/AppRun"
}

raven_startup "$@"
unset -f raven_startup raven_purpose raven_list raven_find_problem raven_tell raven_install_command raven_packages raven_family raven_find_library
unset raven_log
