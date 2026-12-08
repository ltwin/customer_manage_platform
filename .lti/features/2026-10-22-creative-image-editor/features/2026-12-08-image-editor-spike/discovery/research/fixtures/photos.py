"""python3 photos.py CACHE [--raw]  (Pillow 12.2, sRGB straight RGBA)."""
import hashlib
import io
import json
import sys
from pathlib import Path
from PIL import Image, ImageCms, __version__, features

cache = Path(sys.argv[1])
# The input list is fixed to the two published dimensions below.
Image.MAX_IMAGE_PIXELS = 200_000_000
samples = [
    ("fronalpstock", (10109, 4542), "Hannes Röst", "CC BY-SA 3.0",
     "https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg",
     "https://upload.wikimedia.org/wikipedia/commons/3/3f/Fronalpstock_big.jpg"),
    ("orion", (12640, 15546), "ESO/J. Emerson/VISTA. Acknowledgment: Cambridge Astronomical Survey Unit",
     "CC BY 4.0", "https://www.eso.org/public/images/eso1006a/",
     "https://cdn.eso.org/images/large/eso1006a.jpg"),
]
result = []
for name, size, credit, license_name, page, url in samples:
    source = cache / (name + ".jpg")
    with Image.open(source) as photo:
        assert photo.size == size
        profile = photo.info["icc_profile"]
        transform = ImageCms.buildTransformFromOpenProfiles(
            ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB"),
            "RGB", "RGB", renderingIntent=0)
        entry = dict(name=name, credit=credit, license=license_name, source=page, download=url,
                     sourceSize=size, sha256=hashlib.file_digest(source.open("rb"), "sha256").hexdigest(),
                     icc=ImageCms.getProfileName(ImageCms.ImageCmsProfile(io.BytesIO(profile))).strip(),
                     iccSHA256=hashlib.sha256(profile).hexdigest(), targets={})
        # Anchored at upper left. Repeat native pixels when the source is smaller.
        for width, height in [(8192, 8192), (9504, 6336), (10240, 10240)]:
            key = f"{width}x{height}"
            digest = hashlib.sha256()
            output = (cache / f"{name}-{key}.rgba").open("wb") if "--raw" in sys.argv else None
            try:
                for top in range(0, height, 32):
                    count = min(32, height-top)
                    strip = Image.new("RGB", (width, count))
                    for dy in range(count):
                        sy = (top + dy) % photo.height
                        for x in range(0, width, photo.width):
                            run = min(width-x, photo.width)
                            strip.paste(photo.crop((0, sy, run, sy+1)), (x, dy))
                    raw = ImageCms.applyTransform(strip, transform).convert("RGBA").tobytes()
                    digest.update(raw)
                    if output:
                        output.write(raw)
            finally:
                if output:
                    output.close()
            entry["targets"][key] = digest.hexdigest()
        result.append(entry)
print(json.dumps(dict(pillow=__version__, jpeg=features.version_codec("jpg"),
                      lcms=features.version_module("littlecms2"),
                      rule="Native upper-left crop; repeat modulo width/height; embedded ICC to sRGB perceptual; RGBA8 alpha 255; row-major.",
                      samples=result), ensure_ascii=False, indent=2))
