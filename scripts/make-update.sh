#!/usr/bin/env bash
# For developers: builds an update package with only the files that differ from an older release.
#   bash scripts/make-update.sh <git ref of the old release> <output folder> [more files to include, for installations that may be older]
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
old=$1 out=$(realpath -m "$2") extra=" ${*:3} " version=$(node -p 'require("./package.json").version')
work=$(mktemp -d)
name=hostdeck-update-$version
npx vite build >/dev/null
mkdir -p "$work/$name/files" "$out"
{ git ls-files; find dist -type f; } | sort -u | while read -r path; do
  [ -f "$path" ] || continue
  printf '%s  %s\n' "$(sha256sum "$path" | cut -d' ' -f1)" "$path" >>"$work/$name/manifest.txt"
  # The built pages have no copy in git, so they are always included.
  if [[ $path == dist/* || $extra == *" $path "* ]] || ! git show "$old:$path" 2>/dev/null | cmp -s - "$path"; then install -D -m 0644 "$path" "$work/$name/files/$path"; fi
done
echo "$version" >"$work/$name/version.txt"
cp update.sh "$work/$name/update.sh"
tar -C "$work" --owner=0 --group=0 -czf "$out/$name.tar.gz" "$name"
echo "$out/$name.tar.gz: $(find "$work/$name/files" -type f | wc -l) of $(wc -l <"$work/$name/manifest.txt") files"
