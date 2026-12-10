#!/usr/bin/env bash
# Rebuild: bash demo/video/build.sh  (swiftc + ffmpeg, local only, no network)
# This ffmpeg has no drawtext, so cards.swift (AppKit) renders text layers; ffmpeg composes.
set -euo pipefail
cd "$(dirname "$0")"
FF=/opt/homebrew/bin/ffmpeg
EV=../evidence; L=logos
rm -rf work; mkdir -p work frames
swiftc -O cards.swift -o work/cards && work/cards work

# scene NAME DUR [SCREENSHOT|-] [STRIP_Y|-]
scene(){ local name=$1 d=$2 shot=${3:--} sy=${4:--}
  local fo; fo=$(echo "$d - 0.4" | bc)
  local in=(-f lavfi -i "color=c=0x0e1320:s=1920x1080:r=30:d=$d" -loop 1 -framerate 30 -t $d -i work/$name.png)
  local i=2 fc="" cur="[0:v]"
  if [[ $shot != - ]]; then   # 869x504 -> 1311x760, same aspect (no stretch)
    in+=(-loop 1 -framerate 30 -t $d -i "$shot")
    fc+="[$i:v]scale=1311:760:flags=lanczos[im];${cur}[im]overlay=(W-w)/2:250[s1];"; cur="[s1]"; i=$((i+1)); fi
  fc+="${cur}[1:v]overlay[t1];"; cur="[t1]"
  if [[ $sy != - ]]; then     # white band + real logos, own colours/aspect, 100 px tall
    in+=(-loop 1 -framerate 30 -t $d -i $L/tic-logo-red.png -loop 1 -framerate 30 -t $d -i $L/x402_logo.png -loop 1 -framerate 30 -t $d -i $L/genlayer-github-avatar.png)
    local ly=$((sy+30))
    fc+="${cur}drawbox=x=0:y=$sy:w=1920:h=160:color=white:t=fill[b0];"
    fc+="[$i:v]scale=-1:100[a];[$((i+1)):v]scale=-1:100[x];[$((i+2)):v]scale=-1:100[g];"
    fc+="[b0][a]overlay=293:$ly[b1];[b1][x]overlay=1157:$ly[b2];[b2][g]overlay=1517:$ly[b3];"; cur="[b3]"; i=$((i+3)); fi
  fc+="${cur}fade=t=in:d=0.4,fade=t=out:st=$fo:d=0.4[v]"
  in+=(-i "voice/$name.mp3")   # Atlas voiceover, starts 0.3 s in, padded with silence to the scene length
  $FF -y -loglevel error "${in[@]}" -filter_complex "$fc;[$i:a]aformat=sample_rates=44100:channel_layouts=stereo,adelay=300:all=1,apad=whole_dur=$d,atrim=0:$d[a]" -map "[v]" -map "[a]" \
    -c:v libx264 -pix_fmt yuv420p -crf 18 -c:a aac -ar 44100 -t $d work/$name.mp4
  echo "file '$PWD/work/$name.mp4'" >> work/list.txt; }

scene s1 4.5 - 610
scene s2 6
scene s3 7
scene s4 9
scene s5a 4 $EV/bradbury-address-0x0C65-finalized-20261209T1431Z.jpg
scene s5b 3.5 $EV/bradbury-rule1-0x238f79d8-finalized-20261209T1431Z.jpg
scene s5c 3.5 $EV/bradbury-rule2-0xebd00a39-finalized-20261209T1431Z.jpg
scene s6 6 - 820

$FF -y -loglevel error -f concat -safe 0 -i work/list.txt -c:v copy -af loudnorm=I=-14:TP=-1.5:LRA=11 -c:a aac -b:a 160k -ar 44100 -movflags +faststart soukbase-delivery-court-demo.mp4

ts=(2.2 6.6 12.5 19.5 26.5 31 34.5 40); nm=(s1 s2 s3 s4 s5a s5b s5c s6)
for k in ${!ts[@]}; do $FF -y -loglevel error -ss ${ts[$k]} -i soukbase-delivery-court-demo.mp4 -frames:v 1 frames/${nm[$k]}.png; done
rm -rf work
