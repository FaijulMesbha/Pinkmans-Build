#!/usr/bin/env bash
# adb-doctor — is the owner's phone/tablet ready for the acceptance run?
#
#   bash scripts/adb-doctor.sh              # human-readable report
#   bash scripts/adb-doctor.sh --json       # one JSON object (for the conductor)
#   ADB=/path/to/adb bash scripts/adb-doctor.sh
#
# Exit codes: 0 = at least one authorized device, 1 = none / unauthorized / no adb.
# It never installs anything, never changes device state, and never reads a credential.
set -uo pipefail

PKG="com.waffle.learnharness"
JSON=0
[ "${1:-}" = "--json" ] && JSON=1

ADB="${ADB:-}"
if [ -z "$ADB" ]; then
  if command -v adb >/dev/null 2>&1; then
    ADB="$(command -v adb)"
  elif [ -x "$HOME/Android/platform-tools/adb" ]; then
    ADB="$HOME/Android/platform-tools/adb"
  fi
fi

say() { [ "$JSON" -eq 1 ] || printf '%s\n' "$*"; }

if [ -z "$ADB" ] || [ ! -x "$ADB" ]; then
  say "adb: NOT FOUND"
  say ""
  say "Install platform-tools (one of):"
  say "  sudo apt install android-tools-adb            # Debian/Ubuntu/CachyOS"
  say "  sdkmanager 'platform-tools'                    # if ~/Android exists"
  say "Then:  export PATH=\"\$HOME/Android/platform-tools:\$PATH\""
  [ "$JSON" -eq 1 ] && printf '{"ok":false,"reason":"adb-missing"}\n'
  exit 1
fi

"$ADB" start-server >/dev/null 2>&1 || true

mapfile -t AUTHORIZED < <("$ADB" devices | awk 'NR>1 && $2=="device"{print $1}')
mapfile -t UNAUTHORIZED < <("$ADB" devices | awk 'NR>1 && $2=="unauthorized"{print $1}')
mapfile -t OFFLINE < <("$ADB" devices | awk 'NR>1 && $2=="offline"{print $1}')

if [ "${#UNAUTHORIZED[@]}" -gt 0 ]; then
  say "adb: device connected but NOT AUTHORIZED: ${UNAUTHORIZED[*]}"
  say "  → unlock the device and tap \"Allow\" on the USB debugging prompt"
  say "  → tick \"Always allow from this computer\""
  [ "$JSON" -eq 1 ] && printf '{"ok":false,"reason":"unauthorized","serials":["%s"]}\n' "${UNAUTHORIZED[0]}"
  exit 1
fi

if [ "${#AUTHORIZED[@]}" -eq 0 ]; then
  say "adb: no device ($ADB)"
  say ""
  say "Checklist:"
  say "  1. Developer options ON → USB debugging ON"
  say "  2. a DATA cable (not a charge-only one), USB mode = File transfer / PTP"
  say "  3. unlock the phone; tap Allow on the RSA prompt"
  say "  4. Linux only: a udev rule for the vendor, then replug"
  if command -v lsusb >/dev/null 2>&1; then
    say ""
    say "USB devices that look like a phone/tablet:"
    lsusb | grep -Ei 'vivo|samsung|android|google|xiaomi|oneplus' | sed 's/^/  /' || say "  (none found — is the cable connected?)"
    say ""
    say "If the vendor is listed, add a rule (replace <ID> with the 4-hex vendor id above):"
    say "  echo 'SUBSYSTEM==\"usb\", ATTR{idVendor}==\"<ID>\", MODE=\"0666\", GROUP=\"plugdev\"' \\"
    say "    | sudo tee /etc/udev/rules.d/51-android-<ID>.rules"
    say "  sudo udevadm control --reload-rules && sudo udevadm trigger"
  fi
  say ""
  say "Wireless (Android 11+, tablet without a cable):"
  say "  adb pair <tablet-ip>:<pair-port> <6-digit code>   # code is on the tablet"
  say "  adb connect <tablet-ip>:<adb-port>"
  [ "$JSON" -eq 1 ] && printf '{"ok":false,"reason":"no-device"}\n'
  exit 1
fi

if [ "${#OFFLINE[@]}" -gt 0 ]; then
  say "warning: offline devices: ${OFFLINE[*]} (replug or 'adb reconnect')"
fi

appops() { # serial, key
  local out
  out=$("$ADB" -s "$1" shell cmd appops get "$PKG" "$2" 2>/dev/null | tr -d '\r' | tr -s ' ')
  mode=$(printf '%s' "$out" | awk '{print $NF}')
  [ -n "$mode" ] && printf '%s' "$mode" || printf 'unknown'
}

for s in "${AUTHORIZED[@]}"; do
  model=$("$ADB" -s "$s" shell getprop ro.product.model 2>/dev/null | tr -d '\r')
  sdk=$("$ADB" -s "$s" shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r')
  version=$("$ADB" -s "$s" shell dumpsys package "$PKG" 2>/dev/null | tr -d '\r' | awk -F= '/versionName=/{print $2; exit}')
  if [ -n "$version" ]; then app_label="installed $version"; else app_label="not installed yet"; fi
  notif=$(appops "$s" POST_NOTIFICATION)
  exact=$(appops "$s" SCHEDULE_EXACT_ALARM)
  battery=$("$ADB" -s "$s" shell dumpsys deviceidle whitelist 2>/dev/null | tr -d '\r' | grep -c "$PKG")
  notif_state="not granted"
  [ "$notif" = "allow" ] && notif_state="granted"
  exact_state="not allowed"
  [ "$exact" = "allow" ] && exact_state="allowed"
  battery_state="not whitelisted"
  [ "$battery" -gt 0 ] && battery_state="whitelisted"

  if [ "$JSON" -eq 1 ]; then
    printf '{"ok":true,"serial":"%s","model":"%s","sdk":"%s","installed":"%s","notification":"%s","exactAlarm":"%s","battery":"%s"}\n' \
      "$s" "$model" "$sdk" "${version:-no}" "$notif_state" "$exact_state" "$battery_state"
  else
    printf '%-18s %s (SDK %s)\n' "$s" "${model:-unknown}" "${sdk:-?}"
    printf '  app       : %s\n' "$app_label"
    printf '  notif     : %s   (adb: pm grant %s android.permission.POST_NOTIFICATIONS)\n' "$notif_state" "$PKG"
    printf '  exactAlarm: %s   (adb: appops set %s SCHEDULE_EXACT_ALARM allow)\n' "$exact_state" "$PKG"
    printf '  battery   : %s   (adb: dumpsys deviceidle whitelist +%s)\n' "$battery_state" "$PKG"
  fi
done

exit 0
