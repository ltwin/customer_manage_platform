"""From repo root: python3 verify-export.py /absolute/path/to/10240.jpg"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
backend=Path("backend").resolve()
here=Path(__file__).resolve().parent
with tempfile.TemporaryDirectory() as scratch:
    overlay=Path(scratch)/"overlay.json"
    overlay.write_text(json.dumps({"Replace":{str(backend/"internal/creativemedia/i0_export_test.go"):str(here/"export_test.go")}}))
    subprocess.run(["go","test","-overlay",str(overlay),"-run","^TestI0VerifierBoundaries$","-v","-count=1",
                    "./internal/creativemedia"],cwd=backend,check=True,
                   env={**os.environ,"I0_JPEG":str(Path(sys.argv[1]).resolve())})
