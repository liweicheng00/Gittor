#!/usr/bin/env bash
# Makes the brand film from the start: builds the UI and the dev server, takes the pictures of the app,
# draws the film frame by frame, and adds the music. The result is <scratch-dir>/gittor-film.mp4
# (1920x1080, 50 s). Do not commit it: the owner keeps the videos out of the repository.
# Usage: scripts/video/film/film.sh <scratch-dir>
# With FILM_VERTICAL=1 it makes the upright film for a phone, <scratch-dir>/gittor-film-vertical.mp4
# (1080x1920): the same plan, with the text at the top and the window under it.
# Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser. ffmpeg, fluidsynth and
# python3 with numpy and mido must be on the PATH; the music needs the sound font FluidR3_GM
# (apt-get install fluidsynth fluid-soundfont-gm, pip install mido).
set -euo pipefail
scratch=${1:?usage: film.sh <scratch-dir>}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
mkdir -p "$scratch/cfg"
[ -d "$root/ui/node_modules" ] || npm --prefix "$root/ui" ci
npm --prefix "$root/ui" run build
(cd "$root" && cargo build -q -p gittor-devserver)
GITTOR_CONFIG_DIR="$scratch/cfg" "$root/target/debug/gittor-devserver" "$root/ui/dist" 5195 > /dev/null 2>&1 &
server=$!
trap 'kill $server 2> /dev/null || true' EXIT
sleep 2
node "$here/film-shots.mjs" "$scratch/work" "$scratch/shots"
name=gittor-film
[ -z "${FILM_VERTICAL:-}" ] || name=gittor-film-vertical
node "$here/film-render.mjs" "$scratch/shots" "$scratch/$name-raw.mp4"
"$here/film-finish.sh" "$scratch/$name-raw.mp4" "$scratch/$name.mp4"
