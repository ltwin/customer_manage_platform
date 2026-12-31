"""One serial macOS check, including its browser children. Abort on any new swapout."""
import fcntl
import os
from pathlib import Path
import re
import subprocess
import sys
import time

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "v40"))
from guard import BASE, children, headroom, pressure, read, stop

LOG = BASE / "var/v41/qa"


def sample():
    level, swap, disk = pressure()
    writes = int(re.search(r"Swapouts:\s*(\d+)", read("vm_stat"))[1])
    return level, swap, disk, writes, headroom()


def run(args):
    LOG.mkdir(parents=True, exist_ok=True)
    lock = BASE / "var/v39/qa/test.lock"
    lock.parent.mkdir(parents=True, exist_ok=True)
    handle = lock.open("a")
    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    limit = int(os.environ.get("QA_MAX_RSS_MIB", 1950))
    if not 64 <= limit <= 2100:
        raise ValueError("测试子进程上限为 2100 MiB")
    start = sample()
    peak, minimum = 0, start[-1]
    t = time.monotonic()

    def check(initial=False):
        nonlocal minimum
        lv, swap, disk, writes, room = sample()
        minimum = min(minimum, room)
        if (lv != 1 or swap > start[1] + 8 or writes != start[3] or swap >= 6144
                or disk < 16384 or room < 2000 + (limit if initial else 0)
                or peak >= limit or os.getloadavg()[0] > 12 or time.monotonic() - t > 125):
            raise RuntimeError(f"已暂停，压力 {lv}，余量 {room}，换出 {writes-start[3]}，交换 {swap}，峰值 {peak} MiB")

    check(True)
    time.sleep(1.25)
    check(True)
    env = dict(os.environ, EXPO_DEMO="v41", QA_COMPACT="1", QA_LIMIT_BROWSER="1",
               GOMAXPROCS="2", GOMEMLIMIT="640MiB", RAYON_NUM_THREADS="1", SHOOT_REQUIRE_MODELS="1")
    proc = subprocess.Popen(["nice", "-n", "14", *args], env=env, cwd=BASE)
    try:
        while proc.poll() is None:
            peak = max(peak, children(proc.pid)[1])
            check()
            time.sleep(.2)
        check()
        return proc.returncode
    finally:
        if proc.poll() is None:
            stop(proc)
        result = f"{time.strftime('%H:%M:%S')} {Path(args[0]).name} exit={proc.returncode} peak={peak}MiB minRoom={minimum}MiB swapouts={sample()[3]-start[3]} elapsed={time.monotonic()-t:.1f}s"
        with (LOG / "resources.log").open("a") as log:
            print(result, file=log)
        print(result, file=sys.stderr)


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
