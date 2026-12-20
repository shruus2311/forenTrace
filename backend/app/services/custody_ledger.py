import time
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from app.core.config import settings
from threading import Lock
from typing import List
from app.crypto.merkle import MerkleTree
from app.crypto.ed25519_signer import generate_ed25519_keypair, sign_manifest, export_public_key_hex, canonical_json
from app.schemas.custody import CustodyRecordCreate, CustodyRecordRead, MerkleCheckpointRead


def hash_custody_block(index, timestamp, previous_hash, evidence_id, evidence_name,
                       transferred_from, transferred_to, purpose, location):
    payload = {
        "index": index,
        "timestamp": timestamp,
        "previous_block_hash": previous_hash,
        "evidence_id": evidence_id,
        "evidence_name": evidence_name,
        "transferred_from": transferred_from,
        "transferred_to": transferred_to,
        "purpose": purpose,
        "location": location,
    }
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

class CustodyLedgerService:
    """
    Immutable Hash-Linked Chain-of-Custody Service.
    Enforces ISO/IEC 27037 compliance with Merkle checkpointing and Ed25519 witness signatures.
    """
    def __init__(self, database_path: Path | None = None):
        self.database_path = database_path or settings.CUSTODY_DATABASE
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = Lock()
        self.chain: List[CustodyRecordRead] = []
        with closing(sqlite3.connect(self.database_path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS signer (id INTEGER PRIMARY KEY CHECK(id = 1), key BLOB NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS custody (position INTEGER PRIMARY KEY, record TEXT NOT NULL)")
            key = db.execute("SELECT key FROM signer WHERE id = 1").fetchone()
            if key:
                self.priv_key = Ed25519PrivateKey.from_private_bytes(key[0])
            else:
                self.priv_key, _ = generate_ed25519_keypair()
                db.execute("INSERT INTO signer VALUES (1, ?)", (self.priv_key.private_bytes_raw(),))
            self.pub_key = self.priv_key.public_key()
            self.witness_id = f"SOFTWARE_ED25519_{export_public_key_hex(self.pub_key)[:8]}"
            self._load_chain(db)
            if not self.chain and settings.SEED_DEMO_DATA:
                self._initialize_genesis_chain()
                db.executemany("INSERT INTO custody VALUES (?, ?)", [
                    (index, record.model_dump_json()) for index, record in enumerate(self.chain, 1)
                ])

    def _load_chain(self, db):
        self.chain = [
            CustodyRecordRead.model_validate_json(row[0])
            for row in db.execute("SELECT record FROM custody ORDER BY position")
        ]
        previous_hash = "0" * 64
        for index, record in enumerate(self.chain, 1):
            expected = hash_custody_block(
                index, record.timestamp, previous_hash, record.evidence_id,
                record.evidence_name, record.transferred_from, record.transferred_to,
                record.purpose, record.location,
            )
            if record.previous_block_hash != previous_hash or record.block_hash != expected:
                raise ValueError(f"Custody ledger integrity failure at block {index}")
            if record.signing_public_key:
                if record.signing_public_key != export_public_key_hex(self.pub_key):
                    raise ValueError(f"Unexpected custody signing key at block {index}")
                manifest = {
                    "record_number": record.record_number, "evidence_id": record.evidence_id,
                    "block_hash": record.block_hash, "timestamp": record.timestamp,
                }
                self.pub_key.verify(bytes.fromhex(record.cryptographic_signature.removeprefix("SIG:ed25519:")),
                                    canonical_json(manifest).encode("utf-8"))
            previous_hash = record.block_hash

    def _initialize_genesis_chain(self):
        records = [
            (
                "EVD-9801",
                "DC01_PHYSICAL_RAM_IMAGE.raw",
                "Target Machine DC01 / Host Bus Adapter",
                "Encrypted Triage Storage Pod (SN: TPM-8812)",
                "Initial acquisition of volatile physical memory under live intrusion condition",
                "Aegis Data Center Server Room 4, Rack 12",
            ),
            (
                "EVD-9802",
                "BORDER_GATEWAY_TAP_INTERFACE.pcapng",
                "Switch Core TAP Port 4",
                "Network Forensic Ingestion Node 01",
                "TAP packet stream capture for TLS beacon correlation",
                "Aegis Perimeter Security Enclave",
            ),
            (
                "EVD-9805",
                "STAGE2_REFLECTIVE_LOADER.bin",
                "Volatility 3 Malfind Decompilation Subsystem",
                "Malware Sandbox Enclave (VLAN 999 Isolation)",
                "Isolated dynamic detonator inspection of extracted memory shellcode payload",
                "ForenTrace Virtualized Detonation Pod 01",
            ),
        ]

        prev_hash = "0" * 64
        for idx, (ev_id, ev_name, src, dst, purpose, loc) in enumerate(records, start=1):
            timestamp = f"2026-11-04T16:5{idx}:00Z"
            block_hash = hash_custody_block(
                idx, timestamp, prev_hash, ev_id, ev_name, src, dst, purpose, loc,
            )

            # Sign manifest
            manifest = {
                "record_number": f"CC-2026-0884-0{idx}",
                "evidence_id": ev_id,
                "block_hash": block_hash,
                "timestamp": timestamp,
            }
            sig = sign_manifest(self.priv_key, manifest, self.witness_id)

            rec = CustodyRecordRead(
                id=f"CUST-00{idx}",
                record_number=f"CC-2026-0884-0{idx}",
                timestamp=timestamp,
                evidence_id=ev_id,
                evidence_name=ev_name,
                transferred_from=src,
                transferred_to=dst,
                purpose=purpose,
                location=loc,
                cryptographic_signature=f"SIG:ed25519:{sig.signature_hex}",
                witness_key=self.witness_id,
                signing_public_key=export_public_key_hex(self.pub_key),
                integrity_verified=True,
                previous_block_hash=prev_hash,
                block_hash=block_hash,
            )
            self.chain.append(rec)
            prev_hash = block_hash

    def list_records(self) -> List[CustodyRecordRead]:
        with self._lock, closing(sqlite3.connect(self.database_path)) as db:
            self._load_chain(db)
            return list(reversed(self.chain))

    def append_record(self, data: CustodyRecordCreate) -> CustodyRecordRead:
        """Appends a new custody block, cryptographically linked to the previous block hash."""
        with self._lock, closing(sqlite3.connect(self.database_path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._load_chain(db)
            record = self._append_record(data)
            db.execute("INSERT INTO custody VALUES (?, ?)", (len(self.chain), record.model_dump_json()))
            return record

    def _append_record(self, data: CustodyRecordCreate) -> CustodyRecordRead:
        prev_hash = self.chain[-1].block_hash if self.chain else "0" * 64
        next_idx = len(self.chain) + 1
        timestamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        block_hash = hash_custody_block(
            next_idx, timestamp, prev_hash, data.evidence_id, data.evidence_name,
            data.transferred_from, data.transferred_to, data.purpose, data.location,
        )

        manifest = {
            "record_number": f"CC-2026-0884-{next_idx:02d}",
            "evidence_id": data.evidence_id,
            "block_hash": block_hash,
            "timestamp": timestamp,
        }
        sig = sign_manifest(self.priv_key, manifest, self.witness_id)

        rec = CustodyRecordRead(
            id=f"CUST-{next_idx:03d}",
            record_number=f"CC-2026-0884-{next_idx:02d}",
            timestamp=timestamp,
            evidence_id=data.evidence_id,
            evidence_name=data.evidence_name,
            transferred_from=data.transferred_from,
            transferred_to=data.transferred_to,
            purpose=data.purpose,
            location=data.location,
            cryptographic_signature=f"SIG:ed25519:{sig.signature_hex}",
            witness_key=self.witness_id,
            signing_public_key=export_public_key_hex(self.pub_key),
            integrity_verified=True,
            previous_block_hash=prev_hash,
            block_hash=block_hash,
        )

        self.chain.append(rec)
        return rec

    def get_merkle_checkpoint(self, block_count: int | None = None) -> MerkleCheckpointRead:
        with self._lock, closing(sqlite3.connect(self.database_path)) as db:
            self._load_chain(db)
            count = len(self.chain) if block_count is None else block_count
            if count < 1 or count > len(self.chain):
                raise IndexError("Requested checkpoint is outside the custody ledger")
            hashes = [record.block_hash for record in self.chain[:count]]
        return MerkleCheckpointRead(
            checkpoint_id=f"CHK-{int(time.time())}",
            root_hash=MerkleTree(hashes).root or ("0" * 64),
            block_count=len(hashes),
            timestamp=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            proofs_available=True,
        )

custody_ledger_service = CustodyLedgerService()
