#!/bin/bash
# What a build and a test run need on Ubuntu 22.04 or newer.
set -euo pipefail
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \
  build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev patchelf file xdg-utils \
  xvfb x11-utils xdotool imagemagick openbox dbus-x11 gnome-keyring libsecret-tools libglib2.0-bin fonts-dejavu-core fonts-noto-color-emoji desktop-file-utils libfuse2
