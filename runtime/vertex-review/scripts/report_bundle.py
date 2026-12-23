"""Export only the files needed to open a verified standalone team review offline."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sys
import zipfile
from pathlib import Path

ASSET = re.compile(
    r"index\.html|meeting-sheet\.html|clips/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.mp4|thumbs/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.jpg|"
    r"blender_3d/reconstruction/(?:viewer/index\.html|[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/(?:comparison|kick)\.jpg)|"
    r"tactical_lab/full\.html"
)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def display_assets(root: Path, clips: list[dict], generated: bool, kick_frames: list[str] | None = None) -> dict[str, str]:
    result = {"index.html": sha256(root / "index.html")}
    for clip in clips:
        cid = clip["id"]
        result[f"clips/{cid}.mp4"] = clip["clip_sha256"]
        result[f"thumbs/{cid}.jpg"] = clip["thumb_sha256"]
        image = f"blender_3d/reconstruction/{cid}/comparison.jpg"
        if generated and (root / image).is_file():
            result[image] = sha256(root / image)
        if generated and kick_frames and cid in kick_frames:
            kick = f"blender_3d/reconstruction/{cid}/kick.jpg"
            result[kick] = sha256(root / kick)
    if generated:
        for page in ("blender_3d/reconstruction/viewer/index.html", "tactical_lab/full.html"):
            result[page] = sha256(root / page)
    return result


def export_bundle(root: Path, evidence_hash: str, out) -> None:
    """Use the evidence digest pinned by ADE. Do not enumerate a user directory."""
    proof = root / "evidence.json"
    if proof.resolve() != proof or proof.stat().st_size > 4 * 1024 * 1024:
        raise ValueError("Invalid evidence")
    raw = proof.read_bytes()
    if hashlib.sha256(raw).hexdigest() != evidence_hash:
        raise ValueError("Evidence changed")
    evidence = json.loads(raw)
    files = evidence["display_assets"]
    if not isinstance(files, dict) or not files.get("index.html") or files["index.html"] != evidence["index_html_sha256"]:
        raise ValueError("Invalid contents")
    # Verify all entries before writing the first ZIP header. Record each file's
    # identity to detect a replacement between verification and streaming.
    verified = {}
    for name, expected in files.items():
        path = root / name
        if not ASSET.fullmatch(name) or path.resolve() != path or not path.is_file():
            raise ValueError("Invalid display asset")
        stat = path.stat()
        if sha256(path) != expected:
            raise ValueError("A display asset has changed")
        verified[name] = stat
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, stat in verified.items():
            path = root / name
            with path.open("rb") as src:
                current = os.fstat(src.fileno())
                if path.resolve() != path or not os.path.samestat(current, stat) or current.st_mtime_ns != stat.st_mtime_ns:
                    raise ValueError("A display asset was replaced")
                info = zipfile.ZipInfo(name)
                info.file_size = current.st_size
                info.external_attr = 0o600 << 16
                with archive.open(info, "w") as dest:
                    shutil.copyfileobj(src, dest, 256 * 1024)


if __name__ == "__main__":
    export_bundle(Path(sys.argv[1]).resolve(strict=True), sys.argv[2], sys.stdout.buffer)
