"""M0-0 第一批离线复验。没有模型客户端，只接受已验过摘要的原始回图。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

import numpy as np
from PIL import Image


HERE = Path(__file__).resolve().parent
ROOT = next(p for p in HERE.parents if (p / ".git").exists())
BACKEND = ROOT / "backend"


def load(path):
    return json.loads(path.read_text())


def pixels(path):
    with Image.open(path) as im:
        if im.format != "PNG" or im.size != (1024, 1024):
            raise ValueError(f"非同尺寸 PNG {path.name}")
        return np.asarray(im.convert("RGBA")).astype(np.int32)


def diff(a, b):
    return int(np.any(a != b, axis=-1).sum())


def check(task, message):
    if not task:
        raise ValueError(message)


def confirm(data):
    report = load(data / "webgpu/report.json")
    native = load(data / "native/summary.json")
    actual = {f["name"] for f in report["frames"]}
    cases = {"adopt/V1", "adopt/hand", "adopt/V2", "cold/cold", "rework/notch",
             "rework/named", "rework/showV1", "rework/showV2", "rework/showNotch",
             "reopen/cold", "rollback/restored"}
    if native["live_cases"] == 2:
        cases |= {f"reopen/{s}-{n}" for n in "ab" for s in ("patch", "manual")}
    check(cases == actual and len(cases) == len(report["frames"]), "回放缺帧")
    for entry in report["frames"]:
        name = entry["name"]
        raw = pixels(data / "webgpu" / (name.replace("/", "-") + ".png"))
        expected = pixels(data / "native" / (name + ".png"))
        entry["diff_pixels"] = diff(raw, expected)
        entry["rgba_sha256"] = hashlib.sha256(raw.astype("uint8").tobytes()).hexdigest()
        check(entry["diff_pixels"] == 0, f"主线与独立合成有差异 {name}")
    if native["live_cases"] == 2:
        plate = pixels(data / "fixture/plate.png")
        for n in "ab":
            base = pixels(data / f"p1/{n}-original.png")
            binary = pixels(data / f"fixture/{n}.png")[:, :, 0]
            weight = pixels(data / f"fixture/tone-{n}.png")[:, :, :1]
            check(np.unique(weight).tolist() == [0, 64, 128, 192, 255], "缺少五档覆盖")
            check((weight[:, :, 0] <= binary).all(), "手修超出白区")
            expected = (base * weight + plate * (255 - weight) + 127) // 255
            manual = pixels(data / f"webgpu/reopen-manual-{n}.png")
            second = (expected * weight + plate * (255 - weight) + 127) // 255
            check(diff(manual, expected) == 0 and diff(manual, second) > 0, "蒙版未单次生效")
            result = pixels(data / f"webgpu/reopen-patch-{n}.png")
            check(diff(result[binary == 0], plate[binary == 0]) == 0, "保护区污染")
            check(diff(result[binary == 255], base[binary == 255]) == 0, "白区重复混合")
            report[n] = {"after_manual_vs_once": diff(manual, expected),
                         "after_manual_vs_twice": diff(manual, second),
                         "after_manual_vs_initial": diff(manual, result)}
    report["observed"] = native
    report["capacity"] = load(data / "native/capacity/bounds.json")
    (data / "verified.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"通过 {len(cases)} 个画面。已复用本地原始回图 {native['live_cases']} 张，新增模型请求 0。")


def replay(originals):
    parent = ROOT / "var/m00"
    parent.mkdir(parents=True, exist_ok=True)
    data = Path(tempfile.mkdtemp(prefix="replay-", dir=parent))
    print(f"本次复验目录 {data}", flush=True)
    subprocess.run(["go", "run", HERE / "plate.go", data / "fixture"], check=True, cwd=ROOT)
    if originals:
        (data / "p1").mkdir()
        for n in "ab":
            name = n + "-original.png"
            shutil.copyfile(originals / name, data / "p1" / name)
        subprocess.run(["go", "run", HERE / "measure/main.go", data], check=True, cwd=ROOT)
        check(load(data / "p1/metrics.json") == load(HERE / "p1-metrics.json"), "渠道复算不一致")
    env = dict(os.environ)
    env.pop("M00_CHILD", None)
    env["M00_DATA"] = str(data)
    with tempfile.TemporaryDirectory(prefix="m00probe", dir=BACKEND / "internal") as folder:
        target = Path(folder)
        overlay = data / "overlay.json"
        files = {str(target / f.name): str(f) for f in (HERE / "backendprobe").glob("*_test.go")}
        overlay.write_text(json.dumps({"Replace": files}))
        with (data / "native.log").open("w") as log:
            run = subprocess.run(
                ["go", "test", "-p=1", "-overlay=" + str(overlay), "-parallel=1", "-count=1",
                 "-timeout=6m", "-run=^TestRoundTrip$", "-v", "./internal/" + target.name],
                cwd=BACKEND, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=420)
        if run.returncode:
            raise RuntimeError(f"存储检查未通过，见 {data / 'native.log'}")
    subprocess.run(["node", HERE / "export.mjs", data], check=True, cwd=ROOT, timeout=180)
    confirm(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--originals", type=Path, help="只读 a-original.png 和 b-original.png")
    group.add_argument("--verify", type=Path, help="只复核已有导出，无需启动数据库或浏览器")
    args = parser.parse_args()
    if args.verify:
        confirm(args.verify)
    else:
        replay(args.originals)
