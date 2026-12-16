"""Run from repo root. Overlay adds a disposable migration only in the test DB."""
import json
import subprocess
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
backend = Path("backend").resolve()
pkg = backend / "internal/creativemedia"
original = pkg / "gc.go"
anchor = 'const blobHolders = `EXISTS'
live = """EXISTS (SELECT 1 FROM i0_tiles t JOIN i0_history h USING(account_id,root)
WHERE t.account_id=$1 AND t.blob_id=creative_blobs.id) OR """
with tempfile.TemporaryDirectory() as scratch:
    temp = Path(scratch)
    code = original.read_text()
    assert code.count(anchor) == 1
    alt = temp / "gc.go"
    alt.write_text(code.replace(anchor, 'const blobHolders = `' + live + 'EXISTS'))
    overlay = temp / "overlay.json"
    overlay.write_text(json.dumps({"Replace": {
        str(original): str(alt),
        str(pkg / "i0_manifest_test.go"): str(here / "manifest_test.go"),
    }}))
    subprocess.run(["go","test","-overlay",str(overlay),"-run","^TestI0ManifestHistory$",
                    "-count=1","-v","./internal/creativemedia"],cwd=backend,check=True)
