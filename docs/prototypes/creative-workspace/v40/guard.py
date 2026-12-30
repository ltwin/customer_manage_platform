"""Limit one local demo check at a time. Uses macOS pressure signals.

Run from the repository root. Children are the current validation commands,
never services started by launchctl or other browser sessions.
"""
import fcntl
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time

MIB = 1024 * 1024
BASE = Path(__file__).resolve().parents[4]
LOG = BASE / "var/v40/qa"
LIMIT = 2800  # MiB for the validation process tree, including headless Chrome
RESERVE = 1792  # additional estimated headroom for the user's applications


def read(*args):
    return subprocess.check_output(args, text=True, timeout=4).strip()


def headroom():
    # A second early stop alongside kernel pressure. A Docker VM or existing
    # dev service may grow without being a descendant of this process.
    data = read("vm_stat")
    sizes = dict(re.findall(r"^([A-Za-z -]+):\s+(\d+)", data, re.M))
    if not all(k in sizes for k in ("Pages free", "Pages inactive", "File-backed pages")):
        raise ValueError("看不到系统内存页统计")
    pages = int(sizes["Pages free"]) + min(int(sizes["Pages inactive"]), int(sizes["File-backed pages"]))
    return pages * os.sysconf("SC_PAGE_SIZE") // MIB


def check_room(room, required=0):
    if room < RESERVE + required:
        raise RuntimeError(f"系统内存余量估计为 {room} MiB，已暂停本轮测试")


def pressure():
    level = int(read("sysctl", "-n", "kern.memorystatus_vm_pressure_level"))
    usage = read("sysctl", "-n", "vm.swapusage")
    swap = re.search(r"used\s*=\s*([0-9.]+)([MG])", usage)
    if not swap:
        raise ValueError("看不到系统交换空间")
    used = int(float(swap[1]) * (1024 if swap[2] == "G" else 1))
    free = int(shutil.disk_usage(BASE).free / MIB)
    return level, used, free


def children(root):
    rows = [tuple(map(int, line.split())) for line in read("ps", "-axo", "pid=,ppid=,rss=").splitlines()]
    pids = {root}
    while True:
        more = {pid for pid, ppid, _ in rows if ppid in pids} - pids
        if not more:
            break
        pids.update(more)
    values = [rss for pid, _, rss in rows if pid in pids]
    return pids, sum(values) // 1024, [size // 1024 for size in sorted(values, reverse=True)[:4]]


def stop(proc):
    # Only this check and its descendants, including any separate Chrome group.
    pids, _, _ = children(proc.pid)
    for pid in sorted(pids, reverse=True):
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        remaining, _, _ = children(proc.pid)
        for pid in pids & remaining:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        proc.wait()


def check(level, swap, free, start, rss, limit=LIMIT):
    if level != 1 or swap >= 4096 or swap - start >= 768 or free < 6144 or rss >= limit:
        raise RuntimeError(f"已停下测试。内存压力 {level}，交换 {swap} MiB，磁盘可用 {free} MiB，测试占用 {rss} MiB")


def run(args):
    LOG.mkdir(parents=True, exist_ok=True)
    (BASE / "var/v39/qa").mkdir(parents=True, exist_ok=True)
    lock = (BASE / "var/v39/qa/test.lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError("已有一个 V39 或 V40 测试正在运行")
    level, start, free = pressure()
    check(level, start, free, start, 0)
    minimum = headroom()
    # A smaller check can request a stricter cap, never a higher one.
    limit = int(os.environ.get("QA_MAX_RSS_MIB", LIMIT))
    if not 64 <= limit <= LIMIT:
        raise ValueError(f"测试资源上限必须为 64 到 {LIMIT} MiB")
    check_room(minimum, limit)
    if os.getloadavg()[0] > 16:
        raise RuntimeError("系统仍处于高负载，暂缓测试")
    env = dict(os.environ, GOMAXPROCS="2", GOMEMLIMIT="640MiB", RAYON_NUM_THREADS="2",
               NODE_OPTIONS="--max-old-space-size=2048", QA_LIMIT_BROWSER="1", EXPO_DEMO="v40")
    proc = subprocess.Popen(["/usr/bin/nice", "-n", "12", *args], cwd=BASE, env=env)
    peak = 0
    parts = []
    maximum = start
    busy = 0
    try:
        while proc.poll() is None:
            _, rss, sample = children(proc.pid)
            if rss > peak:
                peak, parts = rss, sample
            level, swap, free = pressure()
            maximum = max(maximum, swap)
            check(level, swap, free, start, rss, limit)
            minimum = min(minimum, headroom())
            check_room(minimum)
            busy = busy + 1 if os.getloadavg()[0] > 18 else 0
            if busy >= 12:
                raise RuntimeError("持续高负载，已停下本轮测试")
            try:
                proc.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                pass
        return proc.returncode
    finally:
        if proc.poll() is None:
            stop(proc)
        report = f"{time.strftime('%H:%M:%S')} {Path(args[0]).name} exit={proc.returncode} peakRSS={peak}MiB processes={parts} swap={start}..{maximum}MiB headroomMin={minimum}MiB limit={limit}MiB"
        with (LOG / "resources.log").open("a") as log:
            print(report, file=log)
        print(report, file=sys.stderr)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--self-check"]:
            for v in [(2, 0, 9999, 0, 0), (1, 780, 9999, 0, 0), (1, 0, 9999, 0, LIMIT), (1, 0, 5000, 0, 0), (1, 0, 9999, 0, 400, 400)]:
                try:
                    check(*v)
                except RuntimeError:
                    continue
                raise AssertionError(v)
            for amount, required in [(RESERVE - 1, 0), (RESERVE + LIMIT - 1, LIMIT)]:
                try:
                    check_room(amount, required)
                except RuntimeError:
                    continue
                raise AssertionError(amount)
            check_room(RESERVE + LIMIT, LIMIT)
            print("资源保护分支通过", pressure(), "估计余量", headroom(), "MiB")
        else:
            sys.exit(run(sys.argv[1:]))
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as e:
        print(e, file=sys.stderr)
        sys.exit(75)
