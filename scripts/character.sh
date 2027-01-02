#!/bin/sh
set -eu

if [ $# -lt 2 ]; then
  echo "Usage: bun run character <name> <path to a checkout of engine-avatars> [branch, tag or commit]" >&2
  exit 1
fi
who=$1
checkout=$2
case $who in *[!a-z]* | '') echo "A name has only the letters a to z." >&2; exit 1 ;; esac

home=$(cd "$(dirname "$0")/../apps/overlay/src/presence/vendored" && pwd)
commit=$(git -C "$checkout" rev-parse --verify --end-of-options "${3:-HEAD}^{commit}")
date=$(git -C "$checkout" show -s --format=%cs "$commit")
new=$(mktemp -d)
trap 'rm -rf "${new:?}"' EXIT

git -C "$checkout" archive --output="$new/$who.tar" "$commit" "avatars/$who"
tar -xf "$new/$who.tar" -C "$new"
rm -f "$new/avatars/${who:?}/README.md"
mv "$new/avatars/$who/CHARACTER-LICENSE.md" "$new/avatars/$who/LICENSE"

cd "$new/avatars/$who"
{
  printf '{\n  "from": "engine-avatars/avatars/%s",\n  "commit": "%s",\n  "date": "%s",\n  "files": {\n' "$who" "$commit" "$date"
  find . -type f | sed 's|^\./||' | LC_ALL=C sort | while read -r file; do
    printf '    "%s": "%s"\n' "$file" "$(shasum -a 256 "$file" | cut -d ' ' -f 1)"
  done | sed '$!s/$/,/'
  printf '  }\n}\n'
} > "$new/record.json"

rm -rf "${home:?}/${who:?}"
cp -R "$new/avatars/$who" "$home/$who"
cp "$new/record.json" "$home/$who.json"
echo "$who: version of $date, commit $commit"
