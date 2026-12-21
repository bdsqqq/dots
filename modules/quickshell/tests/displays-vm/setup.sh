#!/usr/bin/env bash
# before the session starts: the vkms outputs, then a writable copy of the
# shell under test and the niri config in the test user's home.
# usage: setup <vkms-setup.sh> <shell dir> <displays.json> <config.kdl> <glass.kdl>
set -euo pipefail
bash "$1"
home=/home/tester
install -d -o tester -g users "$home/.config" "$home/.config/niri"
cp -rT "$2" "$home/.config/quickshell"
cp "$3" "$home/.config/quickshell/controlcenter/displays.json"
cp "$4" "$home/.config/niri/config.kdl"
cp "$5" "$home/.config/niri/glass.kdl"
chmod -R u+w "$home/.config"
chown -R tester:users "$home/.config"
