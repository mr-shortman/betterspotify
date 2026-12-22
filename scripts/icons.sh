#!/bin/bash
# Renders all PNG icons from assets/icon.svg. Needs rsvg-convert (librsvg).
set -euo pipefail
cd "$(dirname "$0")/.."
svg=assets/icon.svg
out=frontend/public/icons

# The system cuts the shape itself: no rounded corners, no transparency.
square() { sed 's/ rx="15"//' "$svg"; }
render() { rsvg-convert -w "$1" -h "$1" -o "$2" "${@:3}"; }

cp "$svg" frontend/public/icon.svg
render 192 "$out/icon-192.png" "$svg"
render 512 "$out/icon-512.png" "$svg"
square | render 180 "$out/apple-touch-icon.png" -b '#f9c737'
square | sed 's/scale(.66)/scale(.54)/' | render 512 "$out/icon-maskable-512.png" -b '#f9c737'

ios=ios/App/Resources/Assets.xcassets/AppIcon.appiconset/icon.png
if [[ -f $ios ]]; then square | render 1024 "$ios" -b '#f9c737'; fi
