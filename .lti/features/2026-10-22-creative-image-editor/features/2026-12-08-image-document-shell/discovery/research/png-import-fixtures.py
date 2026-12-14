"""生成分块边缘、半透明和隐藏 RGB 的可复测 45.9MP / 60MP PNG 样图。"""
import argparse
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photo", type=Path)
    parser.add_argument("output_directory", type=Path)
    parser.add_argument("--extra", action="store_true", help="另生成 10240² 的 WebP 源图")
    args = parser.parse_args()
    args.output_directory.mkdir(parents=True, exist_ok=True)
    photo_cutout(args.photo).save(args.output_directory / "transparent.png", compress_level=6)
    dense_gradient().save(args.output_directory / "dense.png", compress_level=6)

    if args.extra:
        dense_gradient(10240, 10240).save(args.output_directory / "limit.png", compress_level=1)
