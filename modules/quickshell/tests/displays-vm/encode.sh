#!/usr/bin/env bash
# frames from record.sh → <name>.mp4 (real timing, letterboxed to 1600x800
# since the layout's size changes as outputs come and go) and <name>.gif
# (640 px, 15 fps, palettegen). usage: encode <dir> <name>
set -euo pipefail
dir=$1
name=$2
cd "$dir"
ls frames | sort -n > list.txt
[ -s list.txt ] || { echo "no frames in $dir"; exit 1; }
prev=""
: > concat.txt
while read -r f; do
  t=${f%.jpg}
  if [ -n "$prev" ]; then
    printf "file 'frames/%s.jpg'\nduration %s\n" "$prev" "$(awk -v a="$prev" -v b="$t" 'BEGIN{printf "%.3f", (b-a)/1000}')" >> concat.txt
  fi
  prev=$t
done < list.txt
printf "file 'frames/%s.jpg'\nduration 1\nfile 'frames/%s.jpg'\n" "$prev" "$prev" >> concat.txt
box="scale=1600:800:force_original_aspect_ratio=decrease,pad=1600:800:(ow-iw)/2:(oh-ih)/2,setsar=1"
ffmpeg -loglevel error -y -f concat -safe 0 -i concat.txt \
  -vf "$box,fps=15,format=yuv420p" -c:v libx264 -preset veryfast -crf 26 "$name.mp4"
ffmpeg -loglevel error -y -i "$name.mp4" \
  -vf "fps=15,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" "$name.gif"
ls -l "$name.mp4" "$name.gif"
