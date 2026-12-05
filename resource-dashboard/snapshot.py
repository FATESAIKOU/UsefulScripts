"""Validate and atomically publish a snapshot in its destination directory."""
import json
import os
import tempfile
from pathlib import Path
from schema import validate

def write_snapshot(path, snapshot):
    validate(snapshot)
    encoded = (json.dumps(snapshot, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n').encode('utf-8')
    path = Path(path)
    name = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.' + path.name + '.', delete=False) as f:
            name = f.name
            f.write(encoded)
            f.flush()
            os.fsync(f.fileno())
        os.replace(name, path)
        name = None
    finally:
        if name is not None:
            os.unlink(name)
