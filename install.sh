#!/bin/sh
# Install the portable skill only. No network, compilation, host configuration or overwrites.
set -eu
if [ "$#" -ne 1 ] || [ -z "$1" ]; then
    echo 'Usage: sh install.sh SKILLS_DIRECTORY' >&2
    exit 2
fi
case "$1" in
    /*) parent=$1 ;;
    *) parent=$PWD/$1 ;;
esac
src=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
dest=$parent/architecture-waterfall
mkdir -p "$parent"
if ! mkdir "$dest"; then
    echo "Cannot create $dest; no existing installation was changed." >&2
    exit 1
fi
mkdir "$dest/scripts"
for item in Cargo.toml Cargo.lock USAGE.md FACTORY.md PLANNING.md capabilities.mjs capabilities.d.mts routing.mjs fanout.mjs grants.mjs workbench src tests benches pi omp; do
    cp -R "$src/scripts/$item" "$dest/scripts/"
done
# Discovery begins only after the helper sources have been copied.
cp "$src/SKILL.md" "$dest/SKILL.md"
printf 'Installed %s\n' "$dest"
