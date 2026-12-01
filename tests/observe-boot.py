"""Capture only non-sensitive boot predicates after resetting the selected ESP UART."""
import argparse
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import serial

parser = argparse.ArgumentParser()
parser.add_argument("--port", required=True)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
if args.output.exists():
    raise SystemExit("Select a new output file")
port = serial.Serial(port=None, baudrate=115200, timeout=0.2)
port.port = args.port
port.dtr = False
port.rts = False
port.open()
try:
    port.reset_input_buffer()
    port.rts = True
    time.sleep(0.12)
    port.rts = False
    end = time.monotonic() + 12
    data = bytearray()
    while time.monotonic() < end:
        data.extend(port.read(4096))
finally:
    port.close()
log = data.decode(errors="replace")
patterns = {
    "rom": r"ESP-ROM:esp32s3",
    "flashBoot": r"SPI_FAST_FLASH_BOOT",
    "loadedApp": r"Loaded app from partition",
    "application": r"Calling app_main|Starting scheduler|Starting app cpu|Application information|Project name:",
    "panic": r"Guru Meditation Error|invalid header|invalid magic|SHA-256 comparison failed|No bootable app partitions",
}
flags = {name: bool(re.search(pattern, log, re.I)) for name, pattern in patterns.items()}
result = dict(observedAt=datetime.now(timezone.utc).isoformat(), sampleSeconds=12, **flags)
args.output.write_text(json.dumps(result, indent=2) + "\n")
print(result)
raise SystemExit(0 if all(flags[k] for k in ("rom", "flashBoot", "loadedApp", "application")) and not flags["panic"] else 1)
