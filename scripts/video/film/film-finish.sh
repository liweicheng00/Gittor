#!/usr/bin/env bash
# Adds the music to the frames of the brand film and makes the final file.
# Usage: scripts/video/film/film-finish.sh <film-raw.mp4> <out.mp4>
# The cuts of film.html are on the bars of the music: 120 beats in a minute, so a bar is 2 s. The
# music builds with the graph, stops for the pivot, and is full while the app shows. It is calm for the
# line before the end. score.py plays it with the sounds of real instruments: it needs fluidsynth, the
# sound font FluidR3_GM and the Python module mido.
set -euo pipefail
raw=${1:?usage: film-finish.sh <film-raw.mp4> <out.mp4>}
out=${2:?usage: film-finish.sh <film-raw.mp4> <out.mp4>}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(dirname "$out")
echo '{"duration":50,"end":44,"sections":{"build":6,"break":12,"main":16,"calm":40},"accents":[20,24,26,30,33,36]}' > "$tmp/film-music.json"
python3 "$here/../score.py" "$tmp/film-music.json" "$tmp/film-music.wav"
# The dark gradients show steps in a browser without a GPU: deband makes them soft, and a little noise
# hides the rest. The encoder keeps more bits for dark places (aq-mode 3).
ffmpeg -loglevel error -y -i "$raw" -i "$tmp/film-music.wav" \
  -vf "deband=1thr=0.015:2thr=0.015:3thr=0.015:range=22:blur=1,noise=alls=3:allf=u" \
  -c:v libx264 -preset slow -crf 17 -aq-mode 3 -pix_fmt yuv420p -r 30 \
  -c:a aac -b:a 192k -movflags +faststart -shortest "$out"
echo "$out"
