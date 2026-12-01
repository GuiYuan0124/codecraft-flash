"""Differential plan corpus. Arguments are SDK root, Go CLI and Rust CLI."""
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path

root, go, rust = map(lambda x: Path(x).resolve(), sys.argv[1:4])
boards = json.loads((root / "go/targets.json").read_text())
tested = 0
with tempfile.TemporaryDirectory() as d:
    fixture = Path(d) / "case.json"
    def compare(case):
        global tested
        fixture.write_text(json.dumps(case))
        result = [subprocess.run([str(cli), "plan", str(fixture)], capture_output=True) for cli in (go, rust)]
        ok = [r.returncode == 0 for r in result]
        assert ok[0] == ok[1], (tested, case, ok)
        if ok[0]:
            assert json.loads(result[0].stdout) == json.loads(result[1].stdout), (tested, case)
        tested += 1
    for seed in range(100):
        rng = random.Random(seed)
        board = boards[seed % len(boards)]
        size = rng.randint(32, 350) * 4096 + rng.randrange(23)
        case = dict(version=1, target=board["id"], format=board["format"], address=0, sizeBytes=size,
                    sha256=f"{seed:064x}", baud=rng.choice(board["bauds"]), writePolicy="full-image",
                    erasePolicy="touched-sectors", blockBytes=rng.choice([1024,2048,4096]), maxRetries=seed%4,
                    rangeBytes=rng.choice([65536,131072,262144,524288]))
        if board["variants"]:
            case["variant"]=rng.choice(board["variants"])
        compare(case)
        compare(dict(case, writePolicy="selected-ranges", ranges=[dict(offset=0,length=4096), dict(offset=8192,length=size-8192)]))
        compare(dict(case, writePolicy="selected-ranges", ranges=[dict(offset=5,length=4096)]))
        compare(dict(case, maxRetries=4))
    compare(json.loads((root/"examples/watcher-deployment.json").read_text()))
    compare(json.loads((root/"examples/typed-form-deployment.json").read_text()))
print(json.dumps({"seeds":100,"cases":tested,"matched":tested,"maxDifference":0}))
