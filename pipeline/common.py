"""Shared helpers: cached, checksummed, retried downloads with provenance.

Every network fetch made by the pipeline goes through `fetch()`, which:
  * caches the response under data/pipeline/cache/<sha1(url+body)>,
  * retries transient failures with exponential backoff,
  * records url, bytes, SHA-256 and UTC time in a provenance log.
Raw data stays under data/pipeline/ (ignored by Git).
"""
from __future__ import annotations

import hashlib
import http.client
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data" / "pipeline"
CACHE = DATA / "cache"
PROVENANCE = DATA / "provenance.jsonl"
USER_AGENT = "WildfireSim-research-pipeline/1.0"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def log_provenance(record: dict) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    with open(PROVENANCE, "a", encoding="utf8") as f:
        f.write(json.dumps(record, sort_keys=True) + "\n")


def _atomic_write(path: Path, body: bytes) -> None:
    """Write via a unique temp file; retry briefly because Windows virus
    scanners can hold a just-created file open."""
    import os
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(6):
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{attempt}.part")
        try:
            tmp.write_bytes(body)
            tmp.replace(path)
            return
        except PermissionError:
            time.sleep(0.5 * (attempt + 1))
    raise PermissionError(f"could not write cache file {path}")


def fetch(url: str, *, data: bytes | None = None, headers: dict | None = None,
          cache: bool = True, retries: int = 4, timeout: int = 120,
          label: str = "") -> bytes:
    """GET/POST with on-disk cache, retries and provenance logging."""
    key = hashlib.sha1((url + "\n" + (data or b"").decode("latin1") + json.dumps(headers or {}, sort_keys=True)).encode("utf8")).hexdigest()
    path = CACHE / key
    if cache and path.exists():
        return path.read_bytes()
    hdrs = {"User-Agent": USER_AGENT, **(headers or {})}
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=data, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                status = r.status
            if cache:
                _atomic_write(path, body)
            log_provenance({"url": url, "post": data is not None, "status": status,
                            "bytes": len(body), "sha256": sha256_bytes(body),
                            "retrievedAt": utcnow(), "label": label})
            return body
        except urllib.error.HTTPError as e:  # 4xx other than 429 are not retried
            last = e
            if e.code < 500 and e.code != 429:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException, OSError) as e:
            last = e  # includes IncompleteRead / truncated transfers
        time.sleep(min(60, 2 ** attempt * 3))
    raise RuntimeError(f"fetch failed after {retries} attempts: {url}: {last}")


def fetch_range(url: str, start: int, end: int, *, label: str = "", cache: bool = True) -> bytes:
    """Inclusive byte range; cached like fetch()."""
    body = fetch(url, headers={"Range": f"bytes={start}-{end}"}, label=label, cache=cache)
    if len(body) != end - start + 1:
        raise ValueError(f"range read returned {len(body)} bytes, expected {end - start + 1}")
    return body


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # newline="\n": committed JSON keeps LF line endings on Windows too
    with open(path, "w", encoding="utf8", newline="\n") as f:
        f.write(json.dumps(value, indent=1, ensure_ascii=False, allow_nan=False) + "\n")
