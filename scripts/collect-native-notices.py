"""Collect the license files for the locked native and WebAssembly dependencies."""
import hashlib
import json
import subprocess
from collections import defaultdict
from pathlib import Path

root = Path(__file__).resolve().parents[1]
components = {}
for target in ("wasm32-wasip1", "aarch64-apple-darwin", "x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu", "x86_64-apple-darwin"):
    output = subprocess.check_output([
        "cargo", "metadata", "--locked", "--manifest-path", str(root / "rust/bindings/Cargo.toml"),
        "--format-version", "1", "--filter-platform", target,
    ])
    for package in json.loads(output)["packages"]:
        if package["source"]:
            components[(package["name"], package["version"])] = package

texts = {}
owners = defaultdict(list)
lines = ["Third-party Rust crates used to build CodeCraft Flash", ""]
for (name, version), package in sorted(components.items()):
    folder = Path(package["manifest_path"]).parent
    licenses = sorted(f for f in folder.iterdir() if f.is_file() and f.name.upper().startswith(
        ("COPYING", "LICENSE", "LICENCE", "NOTICE", "COPYRIGHT", "UNLICENSE")))
    if not licenses:
        raise SystemExit(f"No license documents for {name} {version}")
    lines.append(f"{name} {version} | {package['license']} | https://crates.io/crates/{name}/{version}")
    for file in licenses:
        body = file.read_text().rstrip()
        digest = hashlib.sha256(body.encode()).hexdigest()
        texts[digest] = body
        owners[digest].append(f"{name} {version} / {file.name}")

for digest, body in texts.items():
    lines.extend(["", "=" * 72, *owners[digest], "", body])
(root / "go/assets/THIRD-PARTY-LICENSES.txt").write_text("\n".join(lines) + "\n")
