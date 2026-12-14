"""隔离测量大图解码、分块和摘要核对。输入基准只读，每个容器串行处理自己的队列。"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from shutil import copyfile
from uuid import uuid4

HERE = Path(__file__).resolve().parent
IMAGE = "postgres:17-alpine"  # 只用本机已有的镜像承载静态二进制，不启动数据库。


def build(root, work):
    backend = root / "backend"
    package = backend / "internal/creativeimagedoc"
    decoder = package / "source_decode.go"
    for src in [decoder, root / "frontend/src/creative-image/state/importTiles.ts"]:
        dest = work / src.relative_to(root)
        dest.parent.mkdir(parents=True, exist_ok=True)
        copyfile(src, dest)
    subprocess.run([sys.executable, HERE / "prepare-probe.py", work, "--decoder", "go"], check=True)
    # 原包的 TestMain 会拉起 PostgreSQL。这里只在独立测试二进制中编译本实验。
    replace = {str(f): "" for f in package.glob("*_test.go")}
    replace[str(package / "worker_probe_test.go")] = str(HERE / "worker_test.go.txt")
    replace[str(decoder)] = str(work / decoder.relative_to(root))
    overlay = work / "overlay.json"
    overlay.write_text(json.dumps({"Replace": replace}))
    subprocess.run(["go", "test", "-p", "3", "-c", "-overlay", overlay, "-o", work / "probe",
                    "./internal/creativeimagedoc"], cwd=backend, check=True,
                   env={**os.environ, "GOOS": "linux", "CGO_ENABLED": "0"})


def batch(work, cpus, hard, soft, *queues, allow_oom=False):
    barrier = int(time.time() * 1000) + 1500

    def start(jobs):
        name = "i1-webp-" + uuid4().hex
        cmd = ["docker", "run", "--name", name, "--network", "none", "--pull=never", "--read-only",
               "--cpus", str(cpus), "--memory", f"{hard}m", "--memory-swap", f"{hard}m",
               "-e", f"GOMAXPROCS={cpus}", "-e", f"GOMEMLIMIT={soft}MiB", "-e", f"START_MS={barrier}",
               "-e", f"JOBS={jobs}", "-v", f"{work}/inputs:/inputs:ro", "-v", f"{work}/probe:/probe:ro",
               "--entrypoint", "/probe", IMAGE, "-test.v", "-test.run", "^TestIsolatedWebP$", "-test.timeout=2m"]
        try:
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=145)
            oom = subprocess.check_output(["docker", "inspect", "-f", "{{.State.OOMKilled}}", name], text=True).strip()
            print(jobs, "exit", proc.returncode, "oom", oom, proc.stdout, flush=True)
            if allow_oom and oom == "true" and proc.returncode == 137:
                return None
            proc.check_returncode()
            match = re.search(r"BATCH start_ms=(\d+) elapsed_ms=(\d+) peak_bytes=(\d+)", proc.stdout)
            if not match:
                raise ValueError("missing worker results")
            return tuple(map(int, match.groups()))
        finally:
            subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL, check=False)

    print("CASE", cpus, hard, soft, queues, flush=True)
    with ThreadPoolExecutor(max_workers=len(queues)) as pool:
        data = list(pool.map(start, queues))
    if None not in data:
        elapsed = max(t + dt for t, dt, _ in data) - min(t for t, _, _ in data)
        jobs = sum(len(q.split(",")) for q in queues)
        print("RESULT", elapsed, "ms", round(60000 * jobs / elapsed, 2), "jobs/min",
              [round(n / 1048576, 1) for _, _, n in data], "MiB", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path, help="含 photo、dense、limit 的 .webp 和 .json")
    parser.add_argument("--smoke", action="store_true", help="只验证三张图，跳过并发与内存边界")
    args = parser.parse_args()
    repo = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
    with tempfile.TemporaryDirectory(prefix="i1-webp-") as tmp:
        work = Path(tmp).resolve()
        (work / "inputs").mkdir()
        for fixture in ["photo", "dense", "limit"]:
            for ext in [".webp", ".json"]:
                copyfile(args.inputs / (fixture + ext), work / "inputs" / (fixture + ext))
        build(repo, work)
        for fixture in ["photo", "dense", "limit"]:
            batch(work, 4, 1024, 768, fixture)
        if not args.smoke:
            for _ in range(3):
                batch(work, 4, 1024, 768, "photo,dense,photo,dense")
                batch(work, 2, 768, 560, "photo,dense", "dense,photo")
            batch(work, 2, 768, 560, "photo:truncated,dense:mismatch,photo:canceled,photo")
            batch(work, 2, 512, 400, "limit", allow_oom=True)
            batch(work, 2, 768, 560, "limit")
            for _ in range(3):
                batch(work, 2, 512, 384, "photo,dense", "dense,photo", allow_oom=True)
            batch(work, 2, 384, 300, "limit", allow_oom=True)
            batch(work, 2, 768, 400, "limit,photo,dense,limit")
