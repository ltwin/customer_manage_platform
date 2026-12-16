"""From repo root: python3 capacity.py CACHE. A temporary main imports the existing payload type."""
import subprocess
import sys
import tempfile
from pathlib import Path
here = Path(__file__).resolve().parent
backend = Path("backend").resolve()
with tempfile.TemporaryDirectory(dir=backend) as scratch:
    program=Path(scratch)/"main.go"
    program.write_bytes((here/"capacity.go").read_bytes())
    subprocess.run(["go","run",str(program),str(Path(sys.argv[1]).resolve())],cwd=backend,check=True)
