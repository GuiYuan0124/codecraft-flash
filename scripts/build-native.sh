#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
platform="$(go env GOOS)_$(go env GOARCH)"
cargo build --locked --manifest-path "$root/rust/bindings/Cargo.toml" --release
mkdir -p "$root/go/lib/$platform" "$root/dist"
cp "$root/rust/bindings/target/release/libmcu_flash_core.a" "$root/go/lib/$platform/libmcu_flash_core.a"
# cgo's build cache does not track the contents of the external Rust archive.
# Force a relink when rebuilding the local CLI after a core change.
(cd "$root/go" && CGO_ENABLED=1 go build -a -tags codecraft_local_core -trimpath -o "$root/dist/codecraft-flash" ./cmd/codecraft-flash)
