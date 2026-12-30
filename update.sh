#!/usr/bin/env bash
#
# Updates an installed HostDeck. Run it from the unpacked update package:
#
#   sudo bash update.sh           compare, show what changes and install it
#   sudo bash update.sh --check   only compare and show what would change
#
# Only new and changed files are copied. Servers, websites, settings and passwords stay as they are.
# If the new version does not start, the previous one is put back by itself.

set -Eeuo pipefail
umask 022
export LC_ALL=C.UTF-8

PACKAGE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
BASE=/opt/hostdeck
APP=/opt/hostdeck/app
DATA=/var/lib/hostdeck
DB=/var/lib/hostdeck/hostdeck.db
LOG=/var/log/hostdeck-update.log
export PATH="$BASE/node/bin:$PATH"

say() { printf '\n\033[1;35m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this script as root: sudo bash update.sh"
[ -f "$PACKAGE/manifest.txt" ] && [ -d "$PACKAGE/files" ] || die "Run update.sh from the unpacked update package. With the full HostDeck folder, use: sudo bash install.sh"
[ -f "$APP/server/index.js" ] && [ -f "$DB" ] || die "HostDeck is not installed on this server. Use install.sh from the full HostDeck folder."
. /etc/hostdeck/hostdeck.env
exec 9>/run/hostdeck-update.lock; flock -n 9 || die "Another update is running."

# ---------------------------------------------------------------- compare

FROM=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$APP/package.json")
TO=$(cat "$PACKAGE/version.txt")
say "HostDeck $FROM is installed, this package has $TO"
[ "$(printf '%s\n%s\n' "$FROM" "$TO" | sort -V | tail -1)" = "$TO" ] || die "A newer version is already installed."

new=() changed=() removed=() same=0
while read -r sum path; do
  if [ ! -f "$APP/$path" ]; then new+=("$path")
  elif [ "$(sha256sum "$APP/$path" | cut -d' ' -f1)" != "$sum" ]; then changed+=("$path")
  else same=$((same + 1)); continue
  fi
  [ -f "$PACKAGE/files/$path" ] || die "This package does not contain $path, which your version $FROM needs. Use the full HostDeck folder and install.sh instead."
  [ "$(sha256sum "$PACKAGE/files/$path" | cut -d' ' -f1)" = "$sum" ] || die "$path in this package is damaged. Unpack the package again."
done <"$PACKAGE/manifest.txt"

# Files of the panel that no longer belong to it. node_modules and anything added elsewhere are not touched.
mapfile -t removed < <(cd "$APP" && find bin dist images scripts server systemd test web -type f 2>/dev/null | sort |
  comm -23 - <(cut -d' ' -f3- "$PACKAGE/manifest.txt" | sort))

show() { # title, sign, paths
  local title=$1 sign=$2 path shown=0; shift 2
  printf '\n  %s: %s\n' "$title" "$#"
  for path; do
    # The built web pages have long generated names, so only their number is shown.
    case $path in dist/assets/*) continue ;; esac
    printf '    %s %s\n' "$sign" "$path"; shown=$((shown + 1))
  done
  [ "$shown" -eq "$#" ] || printf '    %s %s built page files\n' "$sign" "$(($# - shown))"
}
show "New files" + ${new[@]+"${new[@]}"}
show "Updated files" '~' ${changed[@]+"${changed[@]}"}
show "Files no longer needed" - ${removed[@]+"${removed[@]}"}
printf '\n  Unchanged files: %s\n' "$same"

total=$((${#new[@]} + ${#changed[@]} + ${#removed[@]}))
[ "$total" -gt 0 ] || { printf '\n\033[1;32mEverything is up to date.\033[0m\n'; exit 0; }
[ "${1:-}" != --check ] || { printf '\nNothing was changed. Install it with: sudo bash update.sh\n'; exit 0; }

# ---------------------------------------------------------------- save the current version

busy=$(sqlite3 "$DB" "SELECT (SELECT COUNT(*) FROM vps WHERE status IN ('provisioning','deleting')) + (SELECT COUNT(*) FROM apps WHERE status = 'installing') + (SELECT COUNT(*) FROM backups WHERE status IN ('running','restoring'))")
[ "$busy" = 0 ] || die "The panel is still creating something or running a backup. Wait until it is done and run this again."

: >"$LOG"; chmod 600 "$LOG"
SAFE=$DATA/updates/$(date +%Y%m%d-%H%M%S)-$FROM
install -d -m 0700 "$DATA/updates" "$SAFE" "$SAFE/files"
say "Saving version $FROM to $SAFE"
for path in ${changed[@]+"${changed[@]}"} ${removed[@]+"${removed[@]}"}; do
  install -D -m 0644 "$APP/$path" "$SAFE/files/$path"
done

dependencies() { node -e 'console.log(JSON.stringify(Object.entries(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).dependencies).sort()))' "$1"; }
needs_packages=no
if [ -f "$PACKAGE/files/package.json" ] && [ "$(dependencies "$APP/package.json")" != "$(dependencies "$PACKAGE/files/package.json")" ]; then
  needs_packages=yes
  cp -a "$APP/node_modules" "$SAFE/node_modules"
fi

# Every delete below names its folder with :? so that it stops instead of running with an empty name.
rollback() {
  trap - ERR INT TERM
  printf '\n\033[1;31mThe update did not work. Putting version %s back.\033[0m\n' "$FROM" >&2
  { journalctl -u hostdeck -n 40 --no-pager || true; } >>"$LOG" 2>&1
  systemctl stop hostdeck >>"$LOG" 2>&1 || true
  for path in ${new[@]+"${new[@]}"}; do rm -f -- "${APP:?}/${path:?}"; done
  cp -a "$SAFE/files/." "$APP/"
  if [ -d "$SAFE/node_modules" ]; then
    rm -rf -- "${APP:?}/node_modules"
    cp -a "$SAFE/node_modules" "$APP/node_modules"
  fi
  if [ -f "$SAFE/hostdeck.db" ]; then
    rm -f -- "${DB:?}-wal" "${DB:?}-shm"
    install -m 0600 "$SAFE/hostdeck.db" "$DB"
  fi
  install -m 0644 "$APP"/systemd/*.service /etc/systemd/system/
  systemctl daemon-reload
  systemctl start hostdeck
  printf 'Version %s is running again. Details: %s\n' "$FROM" "$LOG" >&2
  exit 1
}
trap rollback ERR INT TERM

# ---------------------------------------------------------------- install

say "Installing $((${#new[@]} + ${#changed[@]})) files"
systemctl stop hostdeck >>"$LOG" 2>&1
sqlite3 "$DB" ".backup '$SAFE/hostdeck.db'"
chmod 600 "$SAFE/hostdeck.db"
for path in ${new[@]+"${new[@]}"} ${changed[@]+"${changed[@]}"}; do
  install -D -o root -g root -m 0644 "$PACKAGE/files/$path" "$APP/$path"
done
for path in ${removed[@]+"${removed[@]}"}; do rm -f -- "${APP:?}/${path:?}"; done
if [ "$needs_packages" = yes ]; then
  say "Installing packages"
  (cd "$APP" && npm ci --omit=dev --no-audit --no-fund) >>"$LOG" 2>&1
fi
sh "$APP/scripts/prepare.sh" >>"$LOG" 2>&1
install -m 0644 "$APP"/systemd/*.service /etc/systemd/system/
systemctl daemon-reload

say "Starting version $TO"
systemctl start hostdeck >>"$LOG" 2>&1
started=no
for _ in $(seq 60); do
  if curl -ksf --noproxy 127.0.0.1 --max-time 5 "https://127.0.0.1:$HOSTDECK_PORT/api/public" 2>/dev/null | grep -q '"plans"'; then started=yes; break; fi
  sleep 1
done
[ "$started" = yes ] || rollback
trap - ERR INT TERM

printf '\n\033[1;32mHostDeck %s is running.\033[0m\n\n' "$TO"
printf '  %s new, %s updated, %s removed, %s unchanged files\n' "${#new[@]}" "${#changed[@]}" "${#removed[@]}" "$same"
printf '  Homepage:  https://%s:%s\n  Sign in:   https://%s:%s/login\n' "$HOSTDECK_PUBLIC_IP" "$HOSTDECK_PORT" "$HOSTDECK_PUBLIC_IP" "$HOSTDECK_PORT"
printf '  The previous version is saved in %s\n' "$SAFE"
