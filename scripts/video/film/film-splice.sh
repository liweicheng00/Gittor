#!/usr/bin/env bash
# Puts a part of the film that was drawn again into the frames of an earlier run, so a small change of
# film.html does not need all frames again.
# Usage: scripts/video/film/film-splice.sh <film-raw.mp4> <part.mp4> <from-seconds> <out-raw.mp4>
# <part.mp4> comes from film-render.mjs with FILM_FROM and FILM_TO; <from-seconds> is its FILM_FROM.
set -euo pipefail
raw=${1:?usage: film-splice.sh <film-raw.mp4> <part.mp4> <from-seconds> <out-raw.mp4>}
part=${2:?}; from=${3:?}; out=${4:?}
len=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$part")
to=$(python3 -c "print($from + $len)")
ffmpeg -loglevel error -y -i "$raw" -i "$part" -filter_complex \
  "[0:v]trim=0:$from,setpts=PTS-STARTPTS[a];[0:v]trim=start=$to,setpts=PTS-STARTPTS[c];[a][1:v][c]concat=n=3:v=1[v]" \
  -map "[v]" -c:v libx264 -preset veryfast -crf 8 -pix_fmt yuv420p -r 30 "$out"
echo "$out"
