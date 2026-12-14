"""生成分块边缘、半透明和隐藏 RGB 的可复测 45.9MP / 60MP PNG 样图。"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image


def photo_cutout(source):
    with Image.open(source) as photo:
        size = photo.size
        width, height = 6480, 3270
        subject = photo.convert("RGB").resize((width // 3, height // 3), Image.Resampling.LANCZOS)
        rgb = np.asarray(subject.resize((width, height), Image.Resampling.BICUBIC))
    x = np.linspace(-1, 1, width, dtype=np.float32)[None, :]
    y = np.linspace(-1, 1, height, dtype=np.float32)[:, None]
    alpha = np.uint8(np.clip((1 - x*x - y*y) * 12, 0, 1) * 255)
    rgba = np.dstack((rgb, alpha))
    rgba[alpha == 0] = 0
    canvas = Image.new("RGBA", size)
    canvas.paste(Image.fromarray(rgba), ((size[0] - width) // 2, (size[1] - height) // 2))
    return canvas


def dense_gradient(width=8193, height=7323):
    x = np.arange(width)[None, :]
    rgba = np.empty((height, width, 4), dtype=np.uint8)
    for top in range(0, height, 64):
        band = rgba[top:top + 64]
        y = np.arange(top, top + len(band))[:, None]
        band[:, :, 0] = ((x + y) // 24) % 256
        band[:, :, 1] = ((2*x + y) // 57) % 256
        band[:, :, 2] = ((x + 3*y) // 35) % 256
        band[:, :, 3] = ((3*x + 7*y) // 16) % 256
    return Image.fromarray(rgba)


def direct_samples(source, output):
    """去掉原 JPEG 的 ICC，保留同一份缩放后样本的三个 8 位布局及独立分块基准。"""
    with Image.open(source) as photo:
        w, h = photo.size
        small = photo.convert("RGB").resize((w // 4, h // 4), Image.Resampling.LANCZOS)
        rgb = small.resize((w, h), Image.Resampling.BICUBIC)
    rgb.info.clear()
    gray = rgb.convert("L")
    for name, image in [("rgb", rgb), ("gray", gray), ("gray-alpha", Image.merge("LA", (gray, rgb.getchannel("G"))))]:
        image.save(output / (name + ".png"), compress_level=6)
        tiles = {}
        for y in range(0, h, 512):
            for x in range(0, w, 512):
                tile = image.crop((x, y, min(x + 512, w), min(y + 512, h))).convert("RGBA")
                if tile.getchannel("A").getbbox():
                    tiles[f"{x//512},{y//512}"] = hashlib.sha256(tile.tobytes()).hexdigest()
        (output / (name + ".json")).write_text(json.dumps({"width": w, "height": h, "tiles": tiles}) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photo", type=Path)
    parser.add_argument("output_directory", type=Path)
    parser.add_argument("--extra", action="store_true", help="另生成三种直接采样 PNG 和 10240² 的 WebP 源图")
    args = parser.parse_args()
    args.output_directory.mkdir(parents=True, exist_ok=True)
    photo_cutout(args.photo).save(args.output_directory / "transparent.png", compress_level=6)
    dense_gradient().save(args.output_directory / "dense.png", compress_level=6)

    if args.extra:
        direct_samples(args.photo, args.output_directory)
        dense_gradient(10240, 10240).save(args.output_directory / "limit.png", compress_level=1)
