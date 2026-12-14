"""核对编码前后的 RGBA，并生成持久化源分块的独立像素基准。"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image


def reference(png, webp):
    assert png.mode == webp.mode == "RGBA" and png.size == webp.size
    width, height = png.size
    tiles = {}
    transparent = hidden = partial = alpha_one = 0
    for top in range(0, height, 512):
        for left in range(0, width, 512):
            rect = (left, top, min(left + 512, width), min(top + 512, height))
            rgba = np.asarray(png.crop(rect))
            np.testing.assert_array_equal(rgba, np.asarray(webp.crop(rect)))
            alpha = rgba[:, :, 3]
            transparent += np.count_nonzero(alpha == 0)
            hidden += np.count_nonzero((alpha == 0) & np.any(rgba[:, :, :3] != 0, axis=2))
            alpha_one += np.count_nonzero(alpha == 1)
            partial += np.count_nonzero((alpha > 0) & (alpha < 255))
            if np.any(alpha):
                tiles[f"{left//512},{top//512}"] = hashlib.sha256(rgba.tobytes()).hexdigest()
    return dict(width=width, height=height, tiles=tiles, transparent=int(transparent),
                hiddenRGB=int(hidden), partial=int(partial), alphaOne=int(alpha_one))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("png", type=Path)
    parser.add_argument("webp", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with Image.open(args.png) as png_image, Image.open(args.webp) as webp_image:
        result = reference(png_image, webp_image)
    args.output.write_text(json.dumps(result) + "\n")
    print({**result, "tiles": len(result["tiles"])})
