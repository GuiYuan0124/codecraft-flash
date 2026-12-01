#!/usr/bin/env bash
# Train and build the native programmer offline. Arguments are an existing
# deployment manifest, the corresponding factory BIN and an output executable.
set -euo pipefail

if [[ $# != 3 ]]; then
    echo 'Usage: build-pgo.sh manifest.json firmware.bin output-executable' >&2
    exit 2
fi

manifest=$1
image=$2
output=$3
crate_dir=$(cd "$(dirname "$0")/.." && pwd)
host=$(rustc -vV | awk '$1 == "host:" { print $2 }')
profdata="$(rustc --print sysroot)/lib/rustlib/$host/bin/llvm-profdata"
if [[ ! -x "$profdata" ]]; then
    echo 'Install LLVM profile tools for the active Rust toolchain with rustup component add llvm-tools-preview.' >&2
    exit 1
fi

# An isolated target directory prevents profile-instrumented artifacts from
# being selected by unrelated cargo builds.
work=$(mktemp -d)
stage=
trap 'rm -rf "$work"; if [[ -n "$stage" ]]; then rm -f "$stage"; fi' EXIT
export CARGO_TARGET_DIR="$work/target"
base_flags=${RUSTFLAGS:-}
export RUSTFLAGS="$base_flags -Cprofile-generate=$work/raw"
mkdir -p "$work/raw"
cargo build --locked --release --manifest-path "$crate_dir/Cargo.toml"
binary="$CARGO_TARGET_DIR/release/mcu-esptool"
"$binary" prepare --jobs 4 "$manifest" "$image" >/dev/null
cargo test --locked --release --manifest-path "$crate_dir/Cargo.toml" --lib
"$profdata" merge -o "$work/merged.profdata" "$work/raw"

export RUSTFLAGS="$base_flags -Cprofile-use=$work/merged.profdata"
cargo build --locked --release --manifest-path "$crate_dir/Cargo.toml"
"$binary" prepare --jobs 4 "$manifest" "$image" >/dev/null
mkdir -p "$(dirname "$output")"
stage=$(mktemp "$(dirname "$output")/.mcu-esptool.XXXXXX")
install -m 755 "$binary" "$stage"
mv -f "$stage" "$output"
stage=
