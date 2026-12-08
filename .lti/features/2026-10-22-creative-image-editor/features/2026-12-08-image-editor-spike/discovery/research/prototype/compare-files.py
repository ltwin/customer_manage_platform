"""Compare two independently decoded final files and check the frozen source."""
from pathlib import Path
import hashlib
import io
import sys
import zlib
from PIL import Image

cache = Path(sys.argv[1])
Image.MAX_IMAGE_PIXELS = 10240**2
for width, height in [(9504, 6336), (10240, 10240)]:
    photos = [cache / f"layers-{width}-{n}.png" for n in range(2)]
    for path in photos:
        with path.open("rb") as source:
            print(path.name, path.stat().st_size, hashlib.file_digest(source,"sha256").hexdigest())
        with Image.open(path) as png:
            png.verify()  # CRC and chunk integrity before decoding
    with Image.open(photos[0]) as a, Image.open(photos[1]) as b:
        if a.size != (width,height) or b.size != a.size or (a.mode,b.mode) != ("RGBA","RGBA"):
            raise ValueError("invalid final PNG dimensions or mode")
        # Byte comparison includes RGB at alpha zero.
        for top in range(0, height, 64):
            box = (0, top, width, min(top + 64, height))
            if a.crop(box).tobytes() != b.crop(box).tobytes():
                raise ValueError(f"pixel mismatch in strip at {top}")
        with (cache / f"orion-{width}x{height}.rgba").open("rb") as source:
            sentinel = None
            for x in range(0, width, 64):
                source.seek(x * 4)
                rgb = tuple(source.read(3))
                if any(rgb):
                    sentinel = a.getpixel((x, 0))
                    if sentinel != rgb + (0,):
                        raise ValueError("hidden RGB lost")
                    break
            if sentinel is None:
                raise ValueError("missing nonzero hidden RGB sample")
            source.seek(32 * 4)
            base = source.read(3)
            blended = a.getpixel((32, 0))
            if blended[3] != 255 or any(abs(v-(s+t)/2)>1 for v,s,t in zip(blended,base,[0,255,255])):
                raise ValueError("layer composite sentinel mismatch")
    # Corrupt only an IDAT payload in the completed file. CRC must reject it.
    damaged = bytearray(photos[0].read_bytes())
    pos = 8
    while damaged[pos+4:pos+8] != b'IDAT':
        pos += 12 + int.from_bytes(damaged[pos:pos+4], "big")
    damaged[pos+8] ^= 1
    try:
        with Image.open(io.BytesIO(damaged)) as png:
            png.verify()
    except (SyntaxError, OSError, zlib.error) as error:
        print(width,height,"decoded pixels",width*height,"maxAbsDiff=0","hidden",sentinel,"blend",blended,"rejected",str(error))
    else:
        raise ValueError("corrupt final file accepted")
