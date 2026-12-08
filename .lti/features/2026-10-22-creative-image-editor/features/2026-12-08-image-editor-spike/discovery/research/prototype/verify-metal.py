"""Validate a saved run-browser.mjs Metal report. Exit 1 for missing evidence."""
import json
from pathlib import Path
import re
import sys


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value)


def verify(report):
    require(not any(key in report for key in ("error", "gpuError", "tslError")), "reported GPU/TSL error")
    require(report["requestedBackend"] == "metal" and
            "metal" in report["adapter"]["architecture"].lower(), "expected Metal adapter")
    require(report["validation"] is None and report["lost"] == "destroyed", "validation or device loss")
    for stage in ("first", "recovered"):
        result = report[stage]
        rows = result["matrix"]
        require(sorted(row["mode"] for row in rows) == list(range(32)), stage + " mode coverage")
        require(all(digest(row["sha256"]) for row in rows), stage + " missing output")
        require(result["planes"] == result["masks"] == result["passes"] == 20 and
                0 < result["sampledPerPass"] <= 16, stage + " workload")
    seams = report["seams"]
    require(sorted(row["edge"] for row in seams) == [256, 512], "seam coverage")
    require(all((row["width"], row["height"], row["maxAbsDiff"], row["first"]) ==
                (997, 1003, 0, None) for row in seams), "seam mismatch")
    rows = report["tsl"]
    require(len(rows) == 8 and {r["id"] for r in rows} ==
            {0, 1, 13, 23, 26, 27, "passThrough", "groupResult"}, "TSL coverage")
    require(all(r["differentChannels"] == r["maxAbsDiff"] == 0 and
                r["first"] is None and digest(r["sha256"]) for r in rows), "TSL pixel mismatch")
    recovery = report["opfsRecovery"]
    for before, after in (("expected", "actual"), ("beforeGPU", "afterGPU")):
        require(digest(recovery[before]) and recovery[before] == recovery[after], "recovery " + before)


if __name__ == "__main__":
    try:
        verify(json.load(sys.stdin) if sys.argv[1] == "-" else json.loads(Path(sys.argv[1]).read_text()))
    except (KeyError, TypeError, ValueError, OSError) as error:
        sys.exit("FAIL: " + str(error))
    print("PASS: Metal, 32+32 modes, two seams, eight TSL cases, OPFS/device recovery")
