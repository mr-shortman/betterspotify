#!/bin/bash
# Makes the sound for calibrating the speakers of a party: a tick every second, every fourth one higher.
# AAC like the music (`media.to_m4a`): browsers place the beginning of AAC files a little differently, and the
# calibration has to include that. The length is CALIBRATION_S in backend/src/betterspotify/party.py.
set -euo pipefail
cd "$(dirname "$0")/.."
pitch='if(lt(mod(t\,4)\,1)\,1760\,1175)'
ffmpeg -v error -y -f lavfi \
  -i "aevalsrc=0.8*exp(-80*mod(t\,1))*sin(2*PI*$pitch*mod(t\,1)):s=48000:d=180" \
  -ac 2 -c:a aac -b:a 96k -map_metadata -1 -movflags +faststart frontend/src/party/tick.m4a
cp frontend/src/party/tick.m4a android/app/src/main/res/raw/tick.m4a
