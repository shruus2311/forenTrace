import csv
import hashlib
import io
from itertools import islice
import json
import math
import re
import sqlite3
import struct
import time
import uuid
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.auth import require_user
from app.core.config import settings
from app.crypto.hasher import compute_file_fingerprint
from app.schemas.custody import CustodyRecordCreate
from app.services.custody_ledger import custody_ledger_service

router = APIRouter(prefix="/investigation", tags=["Live investigation"])


@contextmanager
def vault_db():
    root = settings.LIVE_EVIDENCE_DIR
    root.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(root / "metadata.sqlite3")
    db.row_factory = sqlite3.Row
    try:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS evidence (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, case_id TEXT NOT NULL,
                size INTEGER NOT NULL, sha256 TEXT NOT NULL, sha512 TEXT NOT NULL,
                uploaded_by TEXT NOT NULL, created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS audit (
                id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL, actor TEXT NOT NULL,
                action TEXT NOT NULL, evidence_id TEXT NOT NULL, detail TEXT NOT NULL
            );
        """)
        with db:
            yield db
    finally:
        db.close()


def timestamp():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def audit(db, actor, action, artifact, detail):
    db.execute("INSERT INTO audit(timestamp,actor,action,evidence_id,detail) VALUES (?,?,?,?,?)",
               (timestamp(), actor, action, artifact, detail))


def artifact(db, artifact_id):
    row = db.execute("SELECT * FROM evidence WHERE id=?", (artifact_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Evidence not found")
    return dict(row)


def evidence_path(artifact_id):
    return settings.LIVE_EVIDENCE_DIR / f"{artifact_id}.bin"


@router.get("/evidence")
def list_evidence(user=Depends(require_user)):
    with vault_db() as db:
        return [dict(row) for row in db.execute("SELECT * FROM evidence ORDER BY created_at DESC, id")]


@router.post("/evidence", status_code=201)
async def ingest(request: Request, name: str = Query(min_length=1, max_length=255),
                 case_id: str = Query(min_length=1, max_length=100), user=Depends(require_user)):
    if request.headers.get("content-type") != "application/octet-stream":
        raise HTTPException(415, "Send the file as application/octet-stream")
    if re.search(r"[\\/\x00-\x1f]", name) or not name.strip() or not case_id.strip():
        raise HTTPException(400, "Invalid file or case name")
    limit = settings.MAX_EVIDENCE_BYTES
    try:
        length = int(request.headers.get("content-length", "0"))
    except ValueError:
        raise HTTPException(400, "Invalid content length")
    if length > limit:
        raise HTTPException(413, "Evidence exceeds the configured file limit")
    artifact_id = uuid.uuid4().hex
    root = settings.LIVE_EVIDENCE_DIR
    root.mkdir(parents=True, exist_ok=True)
    staging = root / f"{artifact_id}.pending"
    final = evidence_path(artifact_id)
    sha256, sha512, size = hashlib.sha256(), hashlib.sha512(), 0
    committed = False
    try:
        with staging.open("xb") as output:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, "Evidence exceeds the configured file limit")
                sha256.update(chunk)
                sha512.update(chunk)
                output.write(chunk)
        if not size:
            raise HTTPException(400, "Empty evidence file")
        record = (artifact_id, name, case_id.strip(), size, sha256.hexdigest(), sha512.hexdigest(),
                  user["username"], timestamp())
        with vault_db() as db:
            db.execute("BEGIN IMMEDIATE")
            total = db.execute("SELECT COALESCE(SUM(size),0) FROM evidence").fetchone()[0]
            if total + size > settings.MAX_VAULT_BYTES:
                raise HTTPException(507, "Evidence storage quota exceeded")
            staging.replace(final)
            db.execute("INSERT INTO evidence VALUES (?,?,?,?,?,?,?,?)", record)
            audit(db, user["username"], "INGEST", artifact_id, record[4])
        committed = True
        with vault_db() as db:
            return artifact(db, artifact_id)
    finally:
        staging.unlink(missing_ok=True)
        if not committed:
            final.unlink(missing_ok=True)


def packet_summary(data: bytes):
    formats = {b"\xd4\xc3\xb2\xa1": "<", b"\xa1\xb2\xc3\xd4": ">",
               b"\x4d\x3c\xb2\xa1": "<", b"\xa1\xb2\x3c\x4d": ">"}
    endian = formats.get(data[:4])
    if not endian or len(data) < 24:
        return None
    link_type = struct.unpack_from(endian + "I", data, 20)[0]
    offset, count, captured = 24, 0, 0
    protocols = Counter()
    addresses = Counter()
    while offset + 16 <= len(data):
        _, _, included, _ = struct.unpack_from(endian + "IIII", data, offset)
        offset += 16
        if included > len(data) - offset:
            return {"packets": count, "truncated": True, "link_type": link_type}
        frame = data[offset:offset + included]
        offset += included
        count += 1
        captured += included
        if link_type == 1 and len(frame) >= 34 and frame[12:14] == b"\x08\x00":
            protocol = {6: "TCP", 17: "UDP", 1: "ICMP"}.get(frame[23], str(frame[23]))
            protocols[protocol] += 1
            for raw in (frame[26:30], frame[30:34]):
                addresses[".".join(map(str, raw))] += 1
    return {"packets": count, "captured_bytes": captured, "link_type": link_type,
            "protocols": dict(protocols), "top_ipv4_endpoints": addresses.most_common(20),
            "truncated": offset != len(data)}


def analyze_bytes(data: bytes, name: str):
    frequency = Counter(data)
    entropy = -sum((n / len(data)) * math.log2(n / len(data)) for n in frequency.values())
    signatures = [(b"MZ", "DOS/PE signature"), (b"\x7fELF", "ELF"),
                  (b"%PDF", "PDF"), (b"PK\x03\x04", "ZIP"),
                  (b"\x89PNG", "PNG"), (b"\x0a\x0d\x0d\x0a", "PCAPNG")]
    packet = packet_summary(data)
    file_type = "PCAP" if packet is not None else next((label for magic, label in signatures if data.startswith(magic)), "Unidentified")
    result = {"file_type": file_type, "entropy": round(entropy, 3), "hex_preview": data[:256].hex(" "),
              "printable_strings": [match.group().decode("ascii")[:160] for match in islice(re.finditer(rb"[ -~]{5,}", data[:1024*1024]), 50)],
              "packet_summary": packet}
    if name.lower().endswith((".jsonl", ".csv")):
        text = io.StringIO(data.decode("utf-8-sig", errors="replace"))
        events, malformed, outcomes = 0, 0, Counter()
        if name.lower().endswith(".jsonl"):
            for line in text:
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                    if not isinstance(row, dict):
                        raise ValueError()
                except (ValueError, RecursionError):
                    malformed += 1
                    continue
                events += 1
                outcome = row.get("outcome") or row.get("result") or row.get("status") or row.get("event") or "unspecified"
                outcomes[str(outcome)[:80]] += 1
        else:
            try:
                for row in csv.DictReader(text):
                    events += 1
                    outcome = row.get("outcome") or row.get("response") or row.get("status") or row.get("rcode") or "unspecified"
                    outcomes[str(outcome)[:80]] += 1
            except csv.Error:
                malformed += 1
        result["log_summary"] = {"events": events, "malformed": malformed, "outcomes": outcomes.most_common(20)}
    return result


@router.post("/evidence/{artifact_id}/analyze")
def analyze(artifact_id: str, user=Depends(require_user)):
    with vault_db() as db:
        record = artifact(db, artifact_id)
    path = evidence_path(artifact_id)
    if not path.is_file():
        raise HTTPException(409, "Stored evidence is missing")
    with path.open("rb") as stream:
        data = stream.read(settings.MAX_EVIDENCE_BYTES + 1)
    actual = hashlib.sha256(data).hexdigest()
    valid = len(data) == record["size"] and actual == record["sha256"] and hashlib.sha512(data).hexdigest() == record["sha512"]
    with vault_db() as db:
        audit(db, user["username"], "ANALYZE" if valid else "INTEGRITY_FAILURE", artifact_id, actual)
    if not valid:
        raise HTTPException(409, "Evidence integrity mismatch. Analysis declined.")
    return {"evidence_id": artifact_id, "sha256": actual, "verified": True,
            "size": len(data), "analyzed_at": timestamp(), **analyze_bytes(data, record["name"])}


@router.post("/evidence/{artifact_id}/verify")
def verify(artifact_id: str, user=Depends(require_user)):
    with vault_db() as db:
        record = artifact(db, artifact_id)
    path = evidence_path(artifact_id)
    if not path.is_file():
        raise HTTPException(409, "Stored evidence is missing")
    if path.stat().st_size > settings.MAX_EVIDENCE_BYTES:
        raise HTTPException(409, "Stored evidence exceeds the configured size limit")
    fingerprint = compute_file_fingerprint(path)
    valid = (fingerprint.sha256 == record["sha256"] and fingerprint.sha512 == record["sha512"]
             and fingerprint.byte_count == record["size"])
    with vault_db() as db:
        audit(db, user["username"], "VERIFY" if valid else "INTEGRITY_FAILURE", artifact_id, fingerprint.sha256)
    return {"verified": valid, "expected_sha256": record["sha256"], "computed_sha256": fingerprint.sha256,
            "computed_sha512": fingerprint.sha512, "bytes": fingerprint.byte_count, "verified_at": timestamp()}


class Transfer(BaseModel):
    recipient: str = Field(min_length=1, max_length=200)
    purpose: str = Field(min_length=1, max_length=1000)
    location: str = Field(min_length=1, max_length=200)


@router.post("/evidence/{artifact_id}/transfer", status_code=201)
def transfer(artifact_id: str, payload: Transfer, user=Depends(require_user)):
    with vault_db() as db:
        record = artifact(db, artifact_id)
    verification = verify(artifact_id, user)
    if not verification["verified"]:
        raise HTTPException(409, "Evidence integrity mismatch. Transfer declined.")
    block = custody_ledger_service.append_record(CustodyRecordCreate(
        evidence_id=artifact_id, evidence_name=record["name"], transferred_from=user["username"],
        transferred_to=payload.recipient, purpose=f"{payload.purpose}\nSHA-256: {record['sha256']}",
        location=payload.location, witness_key=user["username"],
    ))
    with vault_db() as db:
        audit(db, user["username"], "TRANSFER", artifact_id, block.block_hash)
    return block


@router.get("/audit")
def list_audit(user=Depends(require_user)):
    with vault_db() as db:
        if user["role"] == "admin":
            rows = db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 500")
        else:
            rows = db.execute("SELECT * FROM audit WHERE actor=? ORDER BY id DESC LIMIT 500", (user["username"],))
        return [dict(row) for row in rows]
