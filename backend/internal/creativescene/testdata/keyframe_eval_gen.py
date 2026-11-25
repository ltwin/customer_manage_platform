"""Reference evaluator for patterns: 关键帧求值. Regenerate: python3 -I keyframe_eval_gen.py keyframe_eval.json"""
import json
import math
import sys
from copy import deepcopy
from pathlib import Path


def eased_progress(interp, t):
    if interp == "linear":
        return t
    if interp == "ease_in":
        return t**3
    if interp == "ease_out":
        return 1 - (1 - t)**3
    if interp == "ease_in_out":
        return 4 * t**3 if t < 0.5 else 1 - ((-2 * t + 2)**3) / 2
    raise ValueError(f"unknown interpolation: {interp}")


def minutes(value):
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


def sample(kind, keys, frame):
    if not keys:
        return None  # an empty channel gives no value; the base value stays
    if frame <= keys[0]["frame"]:
        return keys[0]["value"]
    if frame >= keys[-1]["frame"]:
        return keys[-1]["value"]
    for a, b in zip(keys, keys[1:]):
        if a["frame"] <= frame < b["frame"]:
            break
    if frame == a["frame"] or a["interp"] == "constant" or kind == "discrete":
        return a["value"]
    t = (frame - a["frame"]) / (b["frame"] - a["frame"])
    u = eased_progress(a["interp"], t)
    left, right = a["value"], b["value"]
    if kind == "number":
        return left + (right - left) * u
    if kind == "vector":
        return [x + (y - x) * u for x, y in zip(left, right)]
    if kind == "color":
        rgb = []
        for i in (1, 3, 5):
            ca, cb = int(left[i:i + 2], 16), int(right[i:i + 2], 16)
            rgb.append(min(255, max(0, math.floor(ca + (cb - ca) * u + 0.5))))
        return "#" + "".join(f"{c:02x}" for c in rgb)
    if kind == "time_hhmm":
        ma, mb = minutes(left), minutes(right)
        minute = min(1439, max(0, math.floor(ma + (mb - ma) * u + 0.5)))
        return "%02d:%02d" % divmod(minute, 60)
    if kind != "quaternion":
        raise ValueError(f"unknown sample kind: {kind}")
    qa, qb = left, list(right)
    dot = sum(x * y for x, y in zip(qa, qb))
    if dot < 0:
        qb = [-x for x in qb]
        dot = -dot
    theta = math.acos(min(dot, 1.0))
    if theta < 1e-6:
        q = [x + (y - x) * u for x, y in zip(qa, qb)]
    else:
        s = math.sin(theta)
        wa, wb = math.sin((1 - u) * theta) / s, math.sin(u * theta) / s
        q = [wa * x + wb * y for x, y in zip(qa, qb)]
    n = math.sqrt(sum(x * x for x in q))
    return [x / n for x in q]

def k(frame, value, interp="linear"):
    return {"frame": frame, "value": value, "interp": interp}

h = math.sqrt(0.5)
cases = [
    ("单个关键帧在所有帧取它的值", "number", [k(10, 3.5)], [0, 10, 50]),
    ("首前与尾后取端点值", "number", [k(10, 1), k(20, 3)], [0, 9, 10, 20, 21, 100]),
    ("线性插值", "number", [k(0, 0), k(10, 10), k(30, -10)], [0, 3, 10, 15, 25, 30]),
    ("阶跃保持左值", "number", [k(0, 1, "constant"), k(10, 5)], [0, 5, 9, 10]),
    ("混合插值按左关键帧", "number", [k(0, 0), k(10, 10, "constant"), k(20, 0)], [5, 10, 15, 20]),
    ("向量逐分量插值", "vector", [k(0, [0, 0, 0]), k(4, [4, -8, 2])], [1, 2, 3]),
    ("四元数球面插值", "quaternion", [k(0, [0, 0, 0, 1]), k(10, [0, h, 0, h])], [0, 2, 5, 8, 10]),
    ("四元数走最短路径", "quaternion", [k(0, [0, 0, 0, 1]), k(10, [0, -h, 0, -h])], [5]),
    ("四元数几乎相同时退化为线性", "quaternion", [k(0, [0, 0, 0, 1]), k(10, [0, 1e-9, 0, 1])], [5]),
    ("四元数接近 180 度", "quaternion", [k(0, [0, 0, 0, 1]), k(10, [0, 1, 0, 1e-4])], [5]),
    ("离散布尔只取左值", "discrete", [k(0, True, "constant"), k(10, False, "constant")], [0, 9, 10, 11]),
    ("离散字符串只取左值", "discrete", [k(0, "3:2", "constant"), k(5, "16:9", "constant")], [4, 5]),
    ("离散数组只取左值", "discrete", [k(0, [36, 24], "constant"), k(5, [23.5, 15.6], "constant")], [4, 5]),
    ("空通道不给值", "number", [], [0, 10]),
]
for interp in ("ease_in", "ease_out", "ease_in_out"):
    for kind, left, right in (
        ("number", 0, 16),
        ("vector", [2, 4, -3], [18, -4, -3]),
        ("quaternion", [0, 0, 0, 1], [0, h, 0, h]),
    ):
        cases.append((f"{kind} {interp} 缓动", kind, [k(0, left, interp), k(4, right)], [1, 2, 3]))

cases.extend([
    ("颜色命中、端点外推与阶跃均保留原字符串", "color",
     [k(10, "#AABBCC", "constant"), k(20, "#DDEEFF", "constant"), k(30, "#AABBCC")], [0, 10, 15, 20, 25, 30, 40]),
    ("颜色线性插值逐通道四舍五入并转小写", "color",
     [k(0, "#AABBCC"), k(10, "#A9BcCD"), k(20, "#ABCDEF")], [5, 10, 15]),
    ("颜色 ease_in_out 插值输出小写", "color",
     [k(0, "#AABBCC", "ease_in_out"), k(4, "#003399")], [1, 2, 3]),
    ("当日时刻线性插值按分钟四舍五入并保留端点", "time_hhmm",
     [k(10, "00:00"), k(20, "23:59")], [0, 10, 15, 20, 30]),
    ("当日时刻 ease_in_out 插值", "time_hhmm",
     [k(0, "06:30", "ease_in_out"), k(4, "18:15")], [1, 2, 3]),
    ("当日时刻阶跃保持左值", "time_hhmm",
     [k(10, "06:30", "constant"), k(20, "18:15")], [0, 10, 15, 20, 30]),
])
out = []
for name, kind, keys, frames in cases:
    out.append({"name": name, "kind": kind, "keys": keys,
                "expect": [{"frame": f, "value": sample(kind, keys, f)} for f in frames]})

def rounded(x, scale):
    """Rounds half away from zero, as Go's math.Round; never -0."""
    r = math.copysign(math.floor(abs(x) * scale + 0.5), x) / scale
    return r + 0.0 if r != 0 else 0.0

def normalize_field(field, value):
    if field == "rotation":
        n = math.sqrt(sum(c * c for c in value))
        q = [rounded(c / n, 1e6) for c in value]
        lead = next((c for c in (q[3], q[0], q[1], q[2]) if c != 0), 0)
        if lead < 0:
            q = [0.0 if c == 0 else -c for c in q]
        return None if q == [0, 0, 0, 1] else q
    v = [rounded(c, 1e5) for c in value]
    return v if any(c != 0 for c in v) else None

def evaluate_pose(base, animation, frame):
    """A model instance's pose at frame: each bone channel's value over the
    base pose's field (already in stored form), rest where neither has one.
    Only channel-written fields are normalized so untouched base bones are
    never re-rounded (scene-pose-system 子项 4, Epic 修订 v12)."""
    pose = {bone: dict(entry) for bone, entry in base.items()}
    for path in sorted(animation):
        bone, field = path[len("pose."):].rsplit(".", 1)
        value = sample("vector" if field == "position" else "quaternion", animation[path], frame)
        if value is None:
            continue
        cur = pose.setdefault(bone, {})
        norm = normalize_field(field, value)
        if norm is None:
            cur.pop(field, None)
        else:
            cur[field] = norm
        if not cur:
            pose.pop(bone, None)
    return {bone: pose[bone] for bone in sorted(pose)}

pose_cases = [
    ("骨骼旋转通道球面插值", {}, {"pose.leftUpperArm.rotation": [k(0, [0, 0, 0, 1]), k(10, [0, 0, h, h])]}, [0, 5, 10]),
    ("hips 只有位移通道", {"hips": {"rotation": [0, 0.707107, 0, 0.707107]}}, {"pose.hips.position": [k(0, [0, 0, 0]), k(4, [0.4, -0.2, 0])]}, [2, 4]),
    ("基础姿态与通道混合", {"head": {"rotation": [0.707107, 0, 0, 0.707107]}, "node:5": {"rotation": [0, 0, 0.707107, 0.707107]}},
     {"pose.node:5.rotation": [k(0, [0, 0, 0, 1], "constant"), k(6, [0, 1, 0, 0])], "pose.leftHand.rotation": [k(3, [0, 0, h, h])]}, [0, 5, 6]),
    ("静止关键帧与没有姿态等价，求值结果取 w ≥ 0", {}, {"pose.head.rotation": [k(0, [0, 0, 0, 1]), k(10, [0, 0, 0, -1])],
     "pose.leftHand.rotation": [k(0, [0, 0, -h, -h])], "pose.hips.position": [k(0, [0.0000001, 0, 0])]}, [0, 5, 10]),
]
pose_out = []
for name, base, animation, frames in pose_cases:
    pose_out.append({"name": name, "pose": base, "animation": {p: {"keys": keys} for p, keys in animation.items()},
                     "expect": [{"frame": f, "pose": evaluate_pose(base, animation, f)} for f in frames]})
def merge_pose(base, patch):
    """update_objects' pose on a stored one: written bones merge by field, a
    null one goes back to rest; only written fields are normalized so stored
    bones are never re-rounded, keys sorted, None when nothing is left."""
    pose = {bone: dict(entry) for bone, entry in base.items()}
    for bone, entry in patch.items():
        if entry is None:
            pose.pop(bone, None)
            continue
        cur = pose.setdefault(bone, {})
        for field, value in entry.items():
            norm = normalize_field(field, value)
            if norm is None:
                cur.pop(field, None)
            else:
                cur[field] = norm
        if not cur:
            pose.pop(bone, None)
    return {bone: pose[bone] for bone in sorted(pose)} or None

store_cases = [
    ("按字段合并，位移保留 5 位小数", {"hips": {"rotation": [0, 0.707107, 0, 0.707107]}},
     {"hips": {"position": [0.1234567, 0, -0.0000001]}}),
    ("null 让骨骼回到静止姿势", {"head": {"rotation": [0.258819, 0, 0, 0.965926]}, "leftHand": {"rotation": [0, 0, 0.5, 0.866025]}},
     {"head": None}),
    ("归一化、取 w ≥ 0、去掉静止项，键按字典序", {"spine": {"rotation": [0.1, 0, 0, 0.994987]}},
     {"neck": {"rotation": [0, 0, 0, -1]}, "chest": {"rotation": [0, 0, -0.50025, -0.866458]}, "upperChest": {"rotation": [0, -1, 0, 0]}}),
    ("w 为 0 时第一个非零分量取正", {}, {"node:12": {"rotation": [-0.8, 0, 0.6, 0]}, "jaw": {"rotation": [0, -0.6, 0.8, 0]}}),
    ("全部回到静止姿势时去掉字段", {"hips": {"position": [0.1, 0, 0]}}, {"hips": {"position": [0, 0, 0]}}),
    ("边界四元数只规范化一次，未改动的旧骨骼不漂移", {"leftUpperArm": {"rotation": [0.009026, -0.025573, 0.012937, 0.999549]}},
     {"rightUpperArm": {"rotation": [0.00902564849544323, -0.025572670737089156, 0.012936762843468633, 0.9995485062505675]}}),
]
store_out = [{"name": name, "pose": base, "patch": patch, "expect": merge_pose(base, patch)} for name, base, patch in store_cases]


def channel(*keys):
    return {"keys": keys}


def scene_object(kind, name):
    return {
        "id": f"sobj_{1:021d}", "kind": kind, "name": name, "parent_id": None, "order": 0,
        "transform": {"position": [0, 2, 5], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
        "visible": True, "locked": False,
    }


def scene_snapshot(sky, objects, *, fog=None, camera_id=""):
    return {
        "environment": {"sky": sky, "ambient": {"color": "#ABCDEF", "intensity": 0.5}, "fog": fog},
        "render": {
            "mode": "lit", "exposure_ev": 0, "engine": "workbench", "resolution": "2k",
            "transparent_background": False, "exposure_ev100": 15, "exposure_mode": "ambient",
            "exposure_compensation": 0,
        },
        "timeline": {
            "fps": 24, "range": {"start": 0, "end": 40},
            "markers": [
                {"id": f"smk_{i:021d}", "name": name, "frame": frame, "camera_object_id": camera_id}
                for i, (frame, name) in enumerate(((0, "起始"), (20, "中景"), (40, "结束")), 1)
            ],
        },
        "objects": objects,
    }


def scene_vectors():
    spot = scene_object("light", "聚光灯")
    spot["light"] = {
        "type": "spot", "color": "#AABBCC", "intensity": 40, "cast_shadow": True,
        "distance": 10, "decay": 2, "angle": 0.5, "penumbra": 0.25, "radius_m": 0.1,
    }
    spot["animation"] = {
        "light.intensity": channel(k(10, 60, "ease_out"), k(30, 140)),
        "light.color": channel(k(10, "#AABBCC", "ease_in_out"), k(30, "#CCDDEE")),
        "light.distance": channel(k(10, 12), k(30, 28)),
        "light.angle": channel(k(10, 0.5, "ease_in_out"), k(30, 1)),
        "light.penumbra": channel(k(10, 0.125, "ease_out"), k(30, 0.625)),
    }
    procedural = scene_snapshot(
        {"kind": "procedural", "sun_elevation_deg": 35, "sun_azimuth_deg": 135, "turbidity": 2},
        [spot], fog={"color": "#FFEECC", "near": 1, "far": 50},
    )
    procedural["animation"] = {
        "environment.sky.sun_elevation_deg": channel(k(10, 25, "ease_in_out"), k(30, 65)),
        "environment.ambient.color": channel(k(10, "#ABCDEF", "constant"), k(30, "#6789AB")),
        "environment.ambient.intensity": channel(k(10, 0.5), k(30, 1.5)),
        "environment.fog.color": channel(k(10, "#FFEECC"), k(30, "#999999")),
        "render.exposure_ev": channel(k(10, -2, "ease_out"), k(30, 2)),
    }

    physical = scene_snapshot({
        "kind": "physical", "sun_elevation_deg": 35, "sun_azimuth_deg": 135, "sun_mode": "location",
        "latitude_deg": 31.2304, "longitude_deg": 121.4737, "timezone": "Asia/Shanghai",
        "place": "上海", "date": "2026-11-24", "local_time": "12:00", "north_azimuth_deg": 180,
        "altitude_m": 0, "air_density": 1, "dust_density": 1, "ozone_density": 1,
        "sun_disc": True, "sun_size_deg": 0.545, "sun_strength": 1, "sun_temperature_k": 6500,
        "night": {
            "moon": True, "stars": True, "milky_way": True, "moon_strength": 1, "moon_temperature_k": 6500,
            "stars_strength": 1, "stars_temperature_k": 6500, "night_look": 1,
        },
        "aerial_perspective": {"enabled": True, "distance_scale": 1},
    }, [])
    physical["animation"] = {
        "environment.sky.local_time": channel(k(10, "06:30", "ease_in_out"), k(30, "18:15")),
        "environment.sky.sun_elevation_deg": channel(k(10, 10, "ease_in"), k(30, 50)),
        "environment.sky.sun_azimuth_deg": channel(k(10, 90), k(30, 270)),
        "render.exposure_ev100": channel(k(10, 12), k(30, 16)),
        "render.exposure_compensation": channel(k(10, -1, "ease_out"), k(30, 1)),
    }

    crossing_fog = scene_snapshot(
        {"kind": "color", "color": "#112233"}, [], fog={"color": "#AABBCC", "near": 2, "far": 12},
    )
    crossing_fog["animation"] = {
        "environment.fog.near": channel(k(0, 2), k(20, 14), k(40, 2)),
        "environment.fog.far": channel(k(0, 12), k(20, 4), k(40, 12)),
    }

    camera = scene_object("camera", "主摄像机")
    camera["camera"] = {
        "focal_mm": 35, "sensor_mm": [36, 24], "aspect": "3:2", "near": 0.1, "far": 1000,
        "label": "", "depth_of_field": False, "f_stop": 2.8, "focus": 10, "focus_object_id": "",
        "iso": 100, "shutter_s": 0.00025, "exposure_mode": "ambient", "exposure_compensation": 0,
    }
    static = scene_snapshot({"kind": "color", "color": "#AABBCC"}, [camera], camera_id=camera["id"])

    return [
        ("程序化天空、雾、聚光灯与曝光在首前、命中、中点和尾后的求值", procedural, [0, 10, 20, 40]),
        ("物理天空的当地时刻、太阳角度、EV100 与曝光补偿", physical, [15, 20, 25]),
        ("雾的独立通道在交点及交叉后钳位 far，后续帧恢复", crossing_fog, [0, 10, 15, 40]),
        ("静态场景只剥离播放区间和分镜元数据", static, [20]),
    ]


def evaluate_scene(scene, frame, sample_kinds):
    """Evaluate the field paths used by the scene fixtures on a copy."""
    evaluated = deepcopy(scene)
    evaluated.pop("timeline", None)
    for target in [evaluated, *evaluated["objects"]]:
        for path, track in target.pop("animation", {}).items():
            *parents, field = path.split(".")
            destination = target
            for parent in parents:
                destination = destination[parent]
            destination[field] = sample(sample_kinds[path], track["keys"], frame)
    fog = evaluated["environment"]["fog"]
    if fog is not None and fog["far"] <= fog["near"]:
        fog["far"] = fog["near"] + 0.001
    return evaluated


channels_path = Path(__file__).resolve().parents[1] / "channels.json"
sample_kinds = {entry["path"]: entry["sample"] for entry in json.loads(channels_path.read_text(encoding="utf-8"))}
scene_cases = [
    {"name": name, "scene": scene,
     "expect": [{"frame": frame, "scene": evaluate_scene(scene, frame, sample_kinds)} for frame in frames]}
    for name, scene, frames in scene_vectors()
]

doc = {
    "note": (
        "patterns: 关键帧求值 的共用测试向量。由 Python 参考实现生成，Go 与 TS 求值器须逐项通过（数值容差 1e-9）。"
        "value 为 null 表示通道不给值，保留基础值。"
        "pose_cases 是模型实例按帧求值后的姿态，骨骼通道覆盖基础姿态的同名字段。"
        "pose_store_cases 是 update_objects 的 pose 合并到已存姿态后的存储形态，两端须逐值相等（不用容差），键按字典序，null 表示没有姿态。"
        "scene_cases 的 scene 是完整输入快照，expect[].scene 是按帧求值的完整输出，已剥离 timeline、顶层 animation 和各物件的 animation。"
        "改规则时先改这里。"
    ),
    "tolerance": 1e-9, "cases": out, "pose_cases": pose_out, "pose_store_cases": store_out, "scene_cases": scene_cases,
}
with open(sys.argv[1], "w", encoding="utf-8", newline="\n") as output:
    json.dump(doc, output, ensure_ascii=False, indent=1)
    output.write("\n")
