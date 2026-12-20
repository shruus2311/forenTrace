# ForenTrace

> **Privacy-Preserving Digital Evidence Provenance, Lineage, and Chain-of-Custody Platform**  
> *Every byte has a history. Every action has proof.*

---

## Overview

**ForenTrace** is an enterprise-grade digital forensics and cyber threat intelligence platform engineered for DFIR investigators, enterprise security operations centers, and federal incident response teams.

Built to conform with **ISO/IEC 27037** electronic evidence handling standards, ForenTrace pairs **cryptographically verifiable evidence management** (streaming multi-algorithm bitstream hashing, Ed25519 digital witness signatures, Merkle audit checkpoints) with a **Three.js WebGL provenance topology matrix** and an information-dense cybersecurity workstation interface.

---

## Key Workspaces & Capabilities

- **Intelligence Command Center**: High-value operational indicator cards, live forensic worker job queues, Recharts telemetry, and central 3D evidence provenance matrix.
- **Evidence Repository**: Multi-format artifact management (raw RAM dumps, EnCase `.E01` disk images, `.pcapng` network streams, and Windows `.evtx` logs) with 1-click hash copying (MD5, SHA-1, SHA-256, SSDEEP).
- **Lineage & Provenance Graph**: Interactive node-link graph mapping adversarial execution vectors from initial exploit to lateral movement and exfiltration.
- **Hex Memory & Packet Dissector**: Low-level 16-byte aligned register inspector with parallel ASCII translation, byte representation decoding, and YARA heuristic scan triggers.
- **Chain of Custody & Legal Ledger**: Cryptographically linked custodial transfer blocks with Ed25519 witness key attestation and Merkle checkpoint verification.
- **Workstation Access Terminal**: CAC / FIDO2 hardware token and investigator credential unlock terminal.

---

## Technology Stack

### Frontend Workstation
- **Framework**: React 19, TypeScript, Vite
- **Styling**: Tailwind CSS, CSS Custom Variables
- **3D Engine**: Three.js, React Three Fiber (`@react-three/fiber`), Drei (`@react-three/drei`), Maath (`maath/easing`)
- **Animation & Physics**: Framer Motion / Motion, GSAP
- **Data Visualization**: Recharts
- **Icons & UI**: Lucide React, Custom Dark Design System

### Backend & Cryptographic Engine
- **Framework**: Python 3.13, FastAPI, Pydantic v2
- **Cryptography**: `cryptography` (Ed25519 signatures, RFC 3161 timestamps)
- **Streaming Multi-Hasher**: Memory-safe chunked SHA-256, SHA-512, and MD5
- **Integrity Trees**: Merkle tree inclusion proofs with tamper detection
- **Testing**: Pytest, Playwright (automated multi-view browser verification)

---

## Quickstart

### Prerequisites
- Node.js 18+ and npm
- Python 3.11+ (for backend cryptographic engine)

### 1. Frontend Workstation Setup
```bash
# Install dependencies
npm install

# Start Vite development server
npm run dev
```
Open [http://localhost:5173](http://localhost:5173) in your browser.

### 2. Backend Cryptographic Engine Setup
```bash
# Navigate to backend and install requirements
pip install fastapi uvicorn cryptography pytest pydantic-settings python-multipart

# Run automated cryptographic and API test suite
$env:PYTHONPATH="backend"; python -m pytest backend/tests/ -v

# Start FastAPI server
$env:PYTHONPATH="backend"; python -m uvicorn app.main:app --port 8000 --host 127.0.0.1
```
Interactive Swagger documentation is available at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

---

## Production Build

```bash
npm run build
```

## Ethereum custody checkpoints

Open **Chain of Custody → Blockchain checkpoint**. The panel displays the ledger's
SHA-256 Merkle root and record count. With the FastAPI backend running, select
Live ledger. The hosted frontend also offers a Sample ledger containing the three
deterministic synthetic genesis records.

Connect a browser Ethereum wallet on Sepolia with test ETH for gas. Choose
**Anchor checkpoint** and approve the zero-value transaction to your own wallet.
Save the transaction hash. After mining, paste it into the panel and choose
**Verify transaction** or open it in Sepolia Etherscan.

The transaction contains the custody root and record count. Evidence bytes and
custody details stay off-chain. Verification checks the mined transaction receipt
and compares the payload with the corresponding historical ledger prefix, so
later custody transfers do not invalidate an earlier checkpoint.

The local backend persists custody records and its signing key in
`backend/data/custody.sqlite3` (override with `CUSTODY_DATABASE`). Keep this
private database and its backups secure. To use a separately hosted backend,
set `VITE_FORENSIC_API_URL` at frontend build time and configure the backend's
`CORS_ORIGINS` for the frontend origin. The default is the local API.

Sepolia demonstrates external checkpoint anchoring. Real investigations require
authenticated backend access, protected signing keys and an authorized wallet.

## Demo data

The dashboard uses project-authored fixtures in `src/data/mockForensicsData.ts`,
including cases, evidence metadata, custody events, provenance nodes and telemetry.
The local API seeds a memory-image stand-in, a packet-capture stand-in, and a
binary byte-pattern sample from byte literals in `backend/app/services/evidence_vault.py`.
It also loads two project-authored synthetic datasets from `backend/data/datasets/`.

| Dataset | Evidence ID | Contents |
| --- | --- | --- |
| `workstation-auth.jsonl` | `EVD-9901` | Five workstation login and session events, including successful and denied logins |
| `dns-activity.csv` | `EVD-9902` | Five DNS query outcomes, including successful lookups and NXDOMAIN responses |

Both datasets use fictional hosts and documentation IP addresses. With the local API
running, find them in **Evidence Vault → Logs**, or request
`GET /api/v1/evidence?case_id=case-01`. Verification compares the vault copy
with the SHA-256 of the bundled source. The datasets are designed for demonstrating
evidence inventory and integrity verification.

---

## Security & Evidence Integrity Principles

1. **Original Evidence Immutability**: All evidence bitstreams are accessed in read-only binary mode (`"rb"`). Files are never modified or executed.
2. **Deterministic Cryptographic Manifests**: Canonical JSON sorting guarantees identical hash generation across distributed architectures.
3. **No Unverified Claims**: Verification statuses strictly reflect computed bitstream hashes against origin master seals.
