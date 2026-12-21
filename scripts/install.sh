#!/usr/bin/env bash
# install.sh SOURCE TARGET: puts the built extension into the directory the browser has it loaded from.
#
# The browser needs real files that stay in one place: it resolves a symlink only once, and would stay on
# what it pointed to. A running extension reloads itself when it sees a manifest with another version.
set -euo pipefail

source=$1
target=$2

# version_name names the build. Without a target yet, there is nothing to compare.
if [ -e "$target/manifest.json" ] &&
    [ "$(jq -r .version_name "$source/manifest.json")" = "$(jq -r .version_name "$target/manifest.json")" ]; then
    exit 0
fi

mkdir -p "$target"
for file in "$source"/*; do
    name=$(basename "$file")
    [ "$name" = manifest.json ] || install -m 644 "$file" "$target/$name"
done

# Every install gets a version of its own, from the time in 1/100 s. With --load-extension, the browser remembers
# the first version it has started a service worker for, and starts none when that version comes back.
now=$(date +%s%2N)
version="1.$((now >> 32)).$((now >> 16 & 65535)).$((now & 65535))"
jq --arg version "$version" '.version = $version' "$source/manifest.json" >"$target/manifest.json.new"
# Last, and in one step: this is what tells a running extension that the rest is in place.
mv -f "$target/manifest.json.new" "$target/manifest.json"

for file in "$target"/*; do
    [ -e "$source/$(basename "$file")" ] || rm -f "$file"
done
