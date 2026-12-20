import type { MerkleCheckpoint } from '../lib/custodyAnchor';
import type { EvidenceArtifact } from '../types/forensics';

// ForenTrace Live Enterprise API Client
// Connects React Frontend Workstation to FastAPI Backend Engine

export const API_BASE = import.meta.env.VITE_FORENSIC_API_URL || '';

export interface BackendHealthResponse {
  status: string;
  service: string;
  version: string;
  crypto_engine: string;
  iso_27037_compliance: string;
  timestamp: string;
}

export interface LiveVerificationResponse {
  artifact_id: string;
  is_valid: boolean;
  status: string;
  expected_sha256: string;
  computed_sha256: string;
  computed_sha512: string;
  byte_count: number;
  verified_at: string;
  throughput_mb_s: number;
  discrepancy_details: string | null;
}

export interface LiveCustodyRecord {
  id: string;
  record_number: string;
  timestamp: string;
  evidence_id: string;
  evidence_name: string;
  transferred_from: string;
  transferred_to: string;
  purpose: string;
  location: string;
  cryptographic_signature: string;
  witness_key: string;
  integrity_verified: boolean;
  block_hash: string;
}

export interface LiveEvidenceArtifact {
  id: string;
  name: string;
  case_id: string;
  type: EvidenceArtifact['type'];
  file_size_human: string;
  ingest_date: string;
  source_host: string;
  custodian: string;
  hashes: EvidenceArtifact['hashes'];
  integrity_status: EvidenceArtifact['integrityStatus'];
  last_verified_at: string;
  signature_ed25519: string;
  mitre_techniques: string[];
  derived_artifact_count: number;
  anomaly_score: number;
  notes: string | null;
}

export function authenticatedFetch(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('X-ForenTrace', '1');
  return fetch(path, { ...options, credentials: 'include', headers });
}

export async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const result = await authenticatedFetch(`${API_BASE}/api/v1${path}`, options);
  if (!result.ok) {
    if (result.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('forentrace-session-expired'));
    const body = await result.json().catch(() => null);
    throw new Error(typeof body?.detail === 'string' ? body.detail : `Request failed (${result.status})`);
  }
  return result.json();
}

export const forensicApi = {
  async getHealth(): Promise<BackendHealthResponse | null> {
    try {
      const res = await authenticatedFetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async listEvidence(): Promise<LiveEvidenceArtifact[] | null> {
    try {
      const res = await authenticatedFetch(`${API_BASE}/api/v1/evidence`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async verifyEvidence(artifactId: string): Promise<LiveVerificationResponse | null> {
    try {
      const res = await authenticatedFetch(`${API_BASE}/api/v1/evidence/${artifactId}/verify`, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async listCustodyRecords(): Promise<LiveCustodyRecord[] | null> {
    try {
      const res = await authenticatedFetch(`${API_BASE}/api/v1/custody`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async appendCustodyRecord(recordData: {
    evidence_id: string;
    evidence_name: string;
    transferred_from: string;
    transferred_to: string;
    purpose: string;
    location: string;
    witness_key: string;
  }): Promise<LiveCustodyRecord | null> {
    try {
      const res = await authenticatedFetch(`${API_BASE}/api/v1/custody`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(recordData),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  async getMerkleCheckpoint(blockCount?: number): Promise<MerkleCheckpoint | null> {
    try {
      const res = await authenticatedFetch(`${API_BASE}/api/v1/custody/merkle-checkpoint${blockCount === undefined ? '' : `?block_count=${blockCount}`}`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },
};
