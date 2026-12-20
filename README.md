# ForenTrace

> **Privacy-Preserving Digital Evidence Provenance, Lineage, and Chain-of-Custody Platform**  
> *Every byte has a history. Every action has proof.*

---

## Overview

ForenTrace is a digital evidence investigation and chain-of-custody project.
The authenticated workspace supports uploaded evidence, live SHA-256/SHA-512
verification, static forensic analysis, signed custody transfers, audit events,
and Ethereum Sepolia checkpoint anchoring.

The public portfolio demo presents a separate simulated DFIR command center with
an interactive Three.js provenance graph, investigation views, sample custody
records, and synthetic telemetry. Its hardware authentication and acquisition
controls are demonstrations.

## Working investigation capabilities

- Password-based authentication with server-side sessions and protected API routes.
- Bounded evidence ingestion, persistent metadata and original-byte storage.
- File signature inspection, byte entropy, hexadecimal preview, printable strings,
  classic PCAP packet summaries and structured CSV/JSONL log analysis.
- SHA-256/SHA-512 verification before analysis and custody transfer.
- Ed25519-signed hash-linked custody blocks, historical Merkle checkpoints and
  public Ethereum Sepolia transaction verification.
- Audit records and downloadable structured forensic reports.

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
- **Cryptography**: `cryptography` (Ed25519 signatures, SHA-256 and SHA-512)
- **Streaming Multi-Hasher**: Memory-safe chunked SHA-256, SHA-512, and MD5
- **Integrity Trees**: Merkle tree inclusion proofs with tamper detection
- **Testing**: Pytest, Playwright (automated multi-view browser verification)

---

## Quickstart

### Prerequisites
- Node.js 24 and npm
- Python 3.13 (for backend cryptographic engine)

Run the authenticated workspace using the steps below. To open the standalone
portfolio demo locally, set `VITE_DEMO_MODE=true` before starting Vite.

## Authenticated investigation workspace

The default frontend build requires a real investigator account. Passwords are
verified with salted scrypt hashes, and the API uses expiring, revocable opaque
sessions held in HttpOnly, SameSite cookies. Authentication failures are throttled.
All evidence and custody API requests require a session. The workspace is a shared
single-organization vault, with admin access to the full audit log and investigators
seeing their own events.

For local development, install backend dependencies and provision the first user:

```powershell
pip install -r backend/requirements-dev.txt
$env:PYTHONPATH="backend"
$env:SEED_DEMO_DATA="false"
python -m app.create_user investigator --role admin
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In another terminal, run `npm ci` and `npm run dev`. The development proxy sends API
requests to FastAPI. The account provisioning command prompts for a password.

The live workspace imports collected files (25 MiB per file by default), stores the
original bytes by generated ID, records SHA-256/SHA-512, runs integrity verification
and static analysis, and exports JSON reports. Analysis includes file signatures,
byte entropy, a hex preview, printable strings, JSONL/CSV event counts, and classic
PCAP Ethernet/IPv4 summaries. It does not execute malware or perform hardware
acquisition, RAM image parsing, or live network interception.

Custody transfers bind the uploaded artifact hash to the authenticated investigator
and append a signed hash-linked block. The blockchain panel anchors Merkle checkpoints
to Ethereum Sepolia. The audit trail records ingest, verification, analysis and transfers.

The public Vercel deployment is explicitly built with `VITE_DEMO_MODE=true` and
uses synthetic data. The production container builds the authenticated workspace.

### Deploy on a persistent host

Requirements: Docker Engine with Compose, a DNS hostname pointing at the host,
and access to TCP ports 80 and 443. Set `FORENTRACE_DOMAIN` in your deployment
environment. From the repository root:

```powershell
$env:FORENTRACE_DOMAIN="forentrace.example.com"
docker compose build
docker compose run --rm app python -m app.create_user investigator --role admin
docker compose up -d
```

Caddy terminates TLS, and the API is served under the same origin. The app service
uses secure cookies, a non-root container, a read-only root filesystem and a
persistent data volume. Keep the data volume private, back it up consistently with
the app stopped, and restore it during recovery rehearsals. The volume contains
evidence, custody records, authentication data and the software signing key.
The application uses one server instance and SQLite, and should be deployed as a
single-team workspace. A multi-tenant or regulated deployment needs a separate
authorization design, protected key management and an independent security review.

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
`CORS_ORIGINS` for the frontend origin. The default is the same-origin API (the local Vite proxy forwards to FastAPI).

Sepolia demonstrates external checkpoint anchoring. Real investigations require
authenticated backend access, protected signing keys and an authorized wallet.

## Demo data

The dashboard uses project-authored fixtures in `src/data/mockForensicsData.ts`,
including cases, evidence metadata, custody events, provenance nodes and telemetry.
When demo seeding is enabled, the local API seeds a memory-image stand-in, a packet-capture stand-in, and a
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
