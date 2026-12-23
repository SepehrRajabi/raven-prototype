# Sourced by the AppImage's AppRun. Lets Raven use the GStreamer installed on this system,
# which is what plays GIFs and video stickers.
#
# The AppImage carries GStreamer's core, because WebKit does not start without it, but no
# plugins, and system plugins only load into a GStreamer and GLib at least as new as they
# are. finish-linux-appimage.sh therefore keeps those libraries apart, each in a folder of
# its own under usr/lib/gstreamer-core. Where the system has GStreamer, each library comes
# from the system if it is there and from the AppImage if it is not. Raven is built on the
# oldest release it supports, so the system's copy is never the older one. Where the system
# has no GStreamer, or the mix would not load, everything comes from the AppImage.
#
# RAVEN_GSTREAMER tells the app which it was (system, missing or incompatible), and
# RAVEN_GSTREAMER_PROBLEM what did not load. Setting RAVEN_GSTREAMER=bundled before starting
# Raven keeps to the AppImage's own libraries.

# Sets `found` to where the system's loader would take a 64-bit library from, or nothing.
# Some distributions (Void) keep no ldconfig cache, so its folders are looked through too.
raven_find_library() {
    found=${raven_libraries[$1]:-}
    [ -z "$found" ] || return 0
    local dir class
    for dir in /usr/lib/x86_64-linux-gnu /lib/x86_64-linux-gnu /usr/lib64 /lib64 /usr/lib /lib; do
        [ -f "$dir/$1" ] || continue
        # The fifth byte of an ELF file is 2 when it is 64-bit.
        IFS= read -r -n 5 class <"$dir/$1" 2>/dev/null || true
        [ "$class" = $'\x7fELF\x02' ] || continue
        found="$dir/$1"
        return 0
    done
}

raven_choose_gstreamer() {
    local core="$this_dir/usr/lib/gstreamer-core" asked="${RAVEN_GSTREAMER:-}"
    local LC_ALL=C line dir name found plugins="" all="" gaps="" problems=""
    local -a check=()
    local -A raven_libraries=()
    for dir in "$core"/*/; do all="$all:${dir%/}"; done
    all=${all#:}

    while IFS= read -r line; do
        [[ $line =~ ^[[:space:]]*([^[:space:]]+)\ \(libc6,x86-64.*\)\ =\>\ (.+)$ ]] || continue
        name=${BASH_REMATCH[1]}
        [ -n "${raven_libraries[$name]:-}" ] || raven_libraries[$name]=${BASH_REMATCH[2]}
    done < <(PATH="$PATH:/usr/sbin:/sbin" ldconfig -p 2>/dev/null || true)

    RAVEN_GSTREAMER=missing
    raven_find_library libgstreamer-1.0.so.0
    if [ "$asked" = bundled ]; then
        RAVEN_GSTREAMER=bundled
    elif [ -n "$found" ]; then
        plugins="${found%/*}/gstreamer-1.0"
        for dir in "$core"/*/; do
            dir=${dir%/}
            name=${dir##*/}
            raven_find_library "$name"
            if [ -z "$found" ]; then
                gaps="$gaps:$dir"
            elif [[ $name == libgst* || $name == libgio-* ]]; then
                check+=("$found")
            fi
        done
        gaps=${gaps#:}
        check+=("$this_dir"/usr/lib/x86_64-linux-gnu/gio/modules/*.so)
        # ldd repeats a reason for every library it stops; the first path on the line is dropped
        # so each reason is said once.
        problems=$(LD_LIBRARY_PATH="$this_dir/usr/lib:$this_dir/usr/lib/x86_64-linux-gnu:$gaps" ldd "${check[@]}" 2>&1 | grep -E 'not found|No such file' | sed -E 's/^[[:space:]]+//; s/^[^:]+: ([^:]+: version )/\1/' | sort -u) || true
        if [ -z "$problems" ]; then
            RAVEN_GSTREAMER=system
        else
            RAVEN_GSTREAMER=incompatible
            printf '[raven] The GStreamer on this system cannot be used from the AppImage:\n%s\n' "$problems" >&2
        fi
    fi
    export RAVEN_GSTREAMER RAVEN_GSTREAMER_PROBLEM="${problems:-}"

    # AppRun.wrapped puts the AppImage's own folders in front of LD_LIBRARY_PATH. It also
    # replaces GST_PLUGIN_SYSTEM_PATH_1_0 with a folder of the AppImage, so the system's
    # plugins are named in the variable that adds to it.
    if [ "$RAVEN_GSTREAMER" = system ]; then
        export LD_LIBRARY_PATH="$gaps${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        line=${GST_PLUGIN_PATH_1_0:-${GST_PLUGIN_PATH:-}}
        export GST_PLUGIN_PATH_1_0="${line:+$line:}$plugins"
    else
        export LD_LIBRARY_PATH="$all${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    fi
}

raven_choose_gstreamer
unset -f raven_choose_gstreamer # raven-startup.sh still uses raven_find_library
