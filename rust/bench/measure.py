"""Measure macOS wall time and maximum RSS for identical preparation inputs."""

import json
import re
import statistics
import subprocess
import sys
import time
from pathlib import Path


def measure(command):
    start = time.perf_counter_ns()
    run = subprocess.run(
        ["/usr/bin/time", "-l", *command], capture_output=True, text=True, check=True
    )
    elapsed_ms = (time.perf_counter_ns() - start) / 1_000_000
    rss = int(re.search(r"(\d+)\s+maximum resident set size", run.stderr)[1])
    try:
        compressed_bytes = json.loads(run.stdout)["compressedBytes"]
    except (ValueError, TypeError):
        # The legacy Go test executable prints the size on its own line.
        compressed_bytes = int(re.search(r"(?m)^(\d+)$", run.stdout)[0])
    return {
        "elapsedMs": elapsed_ms,
        "peakRssMiB": rss / 1048576,
        "compressedBytes": compressed_bytes,
    }


def main():
    stage, output, *command = sys.argv[1:]
    samples = [measure(command) for _ in range(5)]
    result = {
        "stage": stage,
        "samples": samples,
        "medianMs": statistics.median(sample["elapsedMs"] for sample in samples),
        "medianPeakRssMiB": statistics.median(sample["peakRssMiB"] for sample in samples),
    }
    Path(output).write_text(json.dumps(result, indent=2) + "\n")
    print(stage, result["medianMs"], result["medianPeakRssMiB"])


if __name__ == "__main__":
    main()
