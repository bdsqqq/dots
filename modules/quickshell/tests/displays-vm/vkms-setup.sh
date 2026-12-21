#!/usr/bin/env bash
# one vkms device, three pipelines (plane → crtc → encoder → connector).
# connector creation order is niri's naming order: c1 = Virtual-1 (the
# "built-in", connected), c2/c3 = Virtual-2/Virtual-3 (externals, unplugged).
# writing connectors/cN/status later (1 connected, 2 disconnected) makes vkms
# fire a drm hotplug uevent (vkms_configfs.c connector_status_store).
set -euo pipefail

modprobe vkms create_default_dev=0
cfg=/sys/kernel/config
mountpoint -q "$cfg" || mount -t configfs none "$cfg"
d=$cfg/vkms/qs
mkdir "$d"
for i in 1 2 3; do
  mkdir "$d/planes/p$i" "$d/crtcs/k$i" "$d/encoders/e$i" "$d/connectors/c$i"
  echo 1 > "$d/planes/p$i/type"
  ln -s "$d/crtcs/k$i" "$d/planes/p$i/possible_crtcs/"
  ln -s "$d/crtcs/k$i" "$d/encoders/e$i/possible_crtcs/"
  ln -s "$d/encoders/e$i" "$d/connectors/c$i/possible_encoders/"
done
echo 1 > "$d/connectors/c1/status"
echo 2 > "$d/connectors/c2/status"
echo 2 > "$d/connectors/c3/status"
echo 1 > "$d/enabled"
udevadm settle
ls -l /dev/dri
