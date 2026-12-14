"""将 VP8L 原型装入 git archive 产生的临时副本，生产检出保持原逻辑。"""
import argparse
from pathlib import Path
from shutil import copyfile


def replace_once(path, old, new):
    source = path.read_text()
    if source.count(old) != 1:
        raise ValueError(f"Unexpected source shape in {path}")
    path.write_text(source.replace(old, new))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--decoder", choices=["incremental", "go"], default="incremental")
    args = parser.parse_args()
    root = args.archive.resolve()
    if any((p / ".git").exists() for p in (root, *root.parents)):
        parser.error("Use a disposable archive outside a Git checkout")
    package = root / "backend/internal/creativeimagedoc"
    source = package / "source_decode.go"
    old = "if c.Width*c.Height > maxRasterPixels {"
    if args.decoder == "incremental":
        copyfile(Path(__file__).with_name("decoder.go.txt"), package / "webp_probe.go")
        replace_once(source, old, old + '\n\t\tif format == "webp" { return probeLosslessWebP(ctx, data, c.Width, c.Height, consume) }')
    else:
        # Pass only the two fixture layouts through the existing small-image decoder.
        replace_once(source, old, """simpleVP8L := format == "webp" && len(data) >= 25 && string(data[8:16]) == "WEBPVP8L" &&
            data[20] == 0x2f && data[24]>>4 == 1 && int64(binary.LittleEndian.Uint32(data[4:]))+8 == int64(len(data))
        if simpleVP8L {
            n := int64(binary.LittleEndian.Uint32(data[16:]))
            simpleVP8L = n >= 5 && 20+n+n%2 == int64(len(data))
        }
        if c.Width*c.Height > maxRasterPixels && !simpleVP8L {""")
    source = root / "frontend/src/creative-image/state/importTiles.ts"
    old = "  return blob.type === 'image/png' && await isLargeRgbaPng"
    replace_once(source, old, """  if (blob.type === 'image/webp') {
    const header = new DataView(await blob.slice(0, 25).arrayBuffer())
    if (header.byteLength !== 25 || header.getUint32(0) !== 0x52494646 ||
        header.getUint32(4, true) + 8 !== blob.size || header.getUint32(8) !== 0x57454250 ||
        header.getUint32(12) !== 0x5650384c || header.getUint8(20) !== 0x2f) return false
    const size = header.getUint32(16, true), bits = header.getUint32(21, true)
    return size >= 5 && size + size % 2 + 20 === blob.size && (bits >>> 28) === 1 &&
      (bits & 0x3fff) + 1 === width && ((bits >>> 14) & 0x3fff) + 1 === height
  }
""" + old)
