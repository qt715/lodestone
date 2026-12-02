#!/usr/bin/env bash
# Builds Keychron Hall-effect firmware with the Lodestone patches.
#
#   ./build.sh prepare                    clone Keychron/qmk_firmware at BASE and apply patches/ (into .qmk/)
#   ./build.sh build [keyboard:keymap]    build in the QMK Docker image (default keychron/k2_he/ansi:keychron_crt)
#   ./build.sh test                       host test of the rapid trigger state machine (needs a C compiler)
#
# Output: .qmk/.build/<keyboard>_<keymap>.bin. Flash it with ./flash.sh.
set -euo pipefail

BASE=57e682caa0a821e6de1b589e6f983f266151ab02 # Keychron/qmk_firmware branch 2025q3
QMK_IMAGE=${QMK_IMAGE:-ghcr.io/qmk/qmk_cli}
here=$(cd -- "$(dirname -- "$0")" && pwd)
qmk=$here/.qmk

prepare() {
  if [ ! -d "$qmk/.git" ]; then
    git init -q "$qmk"
    git -C "$qmk" remote add origin https://github.com/Keychron/qmk_firmware
  fi
  git -C "$qmk" fetch -q --depth 1 origin "$BASE"
  git -C "$qmk" checkout -q --force "$BASE"
  git -C "$qmk" clean -qfdx -e .build
  git -C "$qmk" submodule update -q --init --recursive --depth 1
  for patch in "$here"/patches/*.patch; do
    git -C "$qmk" apply --index "$patch"
  done
  echo "prepared $qmk at ${BASE:0:12} with $(ls "$here"/patches/*.patch | wc -l) patches"
}

build() {
  [ -d "$qmk/.git" ] || prepare
  local target=${1:-keychron/k2_he/ansi:keychron_crt}
  docker run --rm -u "$(id -u):$(id -g)" -e SKIP_GIT=yes -v "$qmk":/qmk_firmware -w /qmk_firmware \
    "$QMK_IMAGE" make -j"$(nproc)" "$target"
}

host_test() {
  [ -d "$qmk/.git" ] || prepare
  local am=$qmk/keyboards/keychron/common/analog_matrix out
  out=$(mktemp -d)
  ${CC:-cc} -std=gnu11 -Wall -Wextra -Wno-unused-parameter -Werror -O2 -DMATRIX_ROWS=6 -DMATRIX_COLS=16 \
    -I"$here/tests/stub" -I"$am" "$here/tests/rapid_trigger_test.c" "$am/action_rapid_trigger.c" -o "$out/rapid_trigger_test"
  "$out/rapid_trigger_test"
}

case ${1:-} in
  prepare) prepare ;;
  build) build "${2:-}" ;;
  test) host_test ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
