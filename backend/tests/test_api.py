import shutil
import pytest
from app.auth import create_user

from fastapi.testclient import TestClient
from app.core.config import settings
from app.main import app
from app.services.evidence_vault import EvidenceVaultService

client = TestClient(app, headers={"X-ForenTrace": "1"})

@pytest.fixture(autouse=True)
def authenticated_client(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "AUTH_DATABASE", tmp_path / "auth.sqlite3")
    client.cookies.clear()
    create_user("tester", "test-password-only", "admin")
    assert client.post("/api/v1/auth/login", json={"username": "tester", "password": "test-password-only"}).status_code == 200
    yield
    client.cookies.clear()


def test_health_endpoint():
    res = client.get("/health")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "HEALTHY"
    assert "Ed25519" in data["crypto_engine"]

def test_evidence_api_list_and_verify():
    # 1. List evidence
    res = client.get("/api/v1/evidence")
    assert res.status_code == 200
    artifacts = res.json()
    assert len(artifacts) >= 3

    # Check EVD-9801 is present
    target = next((a for a in artifacts if a["id"] == "EVD-9801"), None)
    assert target is not None
    assert target["name"] == "DC01_PHYSICAL_RAM_IMAGE.raw"
    assert target["integrity_status"] == "VERIFIED"

    # 2. Trigger real streaming hash verification
    verify_res = client.post("/api/v1/evidence/EVD-9801/verify")
    assert verify_res.status_code == 200
    v_data = verify_res.json()
    assert v_data["is_valid"] is True
    assert v_data["status"] == "VERIFIED"
    assert v_data["computed_sha256"] == target["hashes"]["sha256"]
    assert v_data["byte_count"] > 0
    assert v_data["throughput_mb_s"] > 0

def test_custody_api_list_append_and_merkle(tmp_path, monkeypatch):
    from app.api.v1 import custody
    from app.services.custody_ledger import CustodyLedgerService

    monkeypatch.setattr(custody, "custody_ledger_service", CustodyLedgerService(tmp_path / "api-test.sqlite3"))
    # 1. List custody records
    res = client.get("/api/v1/custody")
    assert res.status_code == 200
    records = res.json()
    assert len(records) >= 3

    # 2. Append new signed custody block
    new_block_data = {
        "evidence_id": "EVD-9801",
        "evidence_name": "DC01_PHYSICAL_RAM_IMAGE.raw",
        "transferred_from": "ForenTrace Triage Lab",
        "transferred_to": "Federal Secure Evidentiary Locker 04",
        "purpose": "Custody transfer for federal grand jury presentation",
        "location": "Federal Vault 12",
        "witness_key": "HW_TOKEN_TEST_9082"
    }
    append_res = client.post("/api/v1/custody", json=new_block_data)
    assert append_res.status_code == 201
    created_block = append_res.json()
    assert created_block["evidence_id"] == "EVD-9801"
    assert created_block["integrity_verified"] is True
    assert "SIG:ed25519:" in created_block["cryptographic_signature"]
    assert len(created_block["block_hash"]) == 64

    # 3. Check Merkle checkpoint root
    merkle_res = client.get("/api/v1/custody/merkle-checkpoint")
    assert merkle_res.status_code == 200
    m_data = merkle_res.json()
    assert len(m_data["root_hash"]) == 64
    assert m_data["block_count"] >= 4


def test_bundled_datasets_are_listed_and_verify():
    response = client.get("/api/v1/evidence", params={"case_id": "case-01"})
    assert response.status_code == 200
    artifacts = {item["id"]: item for item in response.json()}

    for artifact_id, filename in (
        ("EVD-9901", "workstation-auth.jsonl"),
        ("EVD-9902", "dns-activity.csv"),
    ):
        artifact = artifacts[artifact_id]
        assert artifact["name"] == filename
        assert artifact["type"] == "EVENT_LOGS"
        result = client.post(f"/api/v1/evidence/{artifact_id}/verify")
        assert result.status_code == 200
        assert result.json()["is_valid"] is True
        assert result.json()["computed_sha256"] == artifact["hashes"]["sha256"]


def test_vault_restart_preserves_expected_dataset_hash(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "EVIDENCE_VAULT_DIR", tmp_path)
    vault = EvidenceVaultService()
    artifact = vault.artifacts_db["EVD-9901"]
    path = tmp_path / artifact.name
    shutil.copyfile(tmp_path / "dns-activity.csv", path)

    restarted = EvidenceVaultService()
    altered = restarted.artifacts_db[artifact.id]
    assert altered.integrity_status == "FAILED_VERIFICATION"
    assert altered.hashes.sha256 == artifact.hashes.sha256
    assert restarted.verify_artifact(artifact.id).is_valid is False

def test_historical_checkpoint_survives_restart(tmp_path):
    from app.schemas.custody import CustodyRecordCreate
    from app.services.custody_ledger import CustodyLedgerService

    path = tmp_path / "ledger.sqlite3"
    ledger = CustodyLedgerService(path)
    original = ledger.get_merkle_checkpoint()
    assert original.root_hash == "447a796c90a1b31678b9c0ccb6a79ccee0d48c0ee85e05992bf5a4ae3ce0826e"
    appended = ledger.append_record(CustodyRecordCreate(
        evidence_id="EVD-9801", evidence_name="test.raw",
        transferred_from="Lab", transferred_to="Vault", purpose="Test transfer",
        location="Test facility", witness_key="test",
    ))
    restarted = CustodyLedgerService(path)
    assert restarted.list_records()[0] == appended
    assert restarted.get_merkle_checkpoint().block_count == original.block_count + 1
    assert restarted.get_merkle_checkpoint(original.block_count).root_hash == original.root_hash
    assert restarted.witness_id == ledger.witness_id

def test_live_investigation_auth_upload_analyze_and_transfer(tmp_path, monkeypatch):
    import hashlib
    from app.api.v1 import custody, investigation
    from app.services.custody_ledger import CustodyLedgerService

    monkeypatch.setattr(settings, "LIVE_EVIDENCE_DIR", tmp_path / "live")
    monkeypatch.setattr(settings, "SEED_DEMO_DATA", False)
    ledger = CustodyLedgerService(tmp_path / "live-custody.sqlite3")
    monkeypatch.setattr(investigation, "custody_ledger_service", ledger)
    monkeypatch.setattr(custody, "custody_ledger_service", ledger)
    anonymous = TestClient(app)
    assert anonymous.get("/api/v1/investigation/evidence").status_code == 401
    assert anonymous.get("/api/v1/custody").status_code == 401
    assert anonymous.post("/api/v1/auth/login", json={"username": "tester", "password": "bad"}).status_code == 403
    assert client.post("/api/v1/auth/login", json={"username": "tester", "password": "bad"}).status_code == 401
    assert client.get("/api/v1/custody/merkle-checkpoint").status_code == 404

    content = b'{"event":"login","result":"denied"}\n{"event":"login","result":"success"}\n'
    response = client.post("/api/v1/investigation/evidence",
                           params={"name": "auth.jsonl", "case_id": "case-test"},
                           headers={"Content-Type": "application/octet-stream"}, content=content)
    assert response.status_code == 201
    item = response.json()
    assert item["sha256"] == hashlib.sha256(content).hexdigest()
    assert item["uploaded_by"] == "tester"
    assert client.get("/api/v1/investigation/evidence").json()[0]["id"] == item["id"]
    url = f"/api/v1/investigation/evidence/{item['id']}"
    analysis = client.post(url + "/analyze").json()
    assert analysis["verified"] is True
    assert dict(analysis["log_summary"]["outcomes"]) == {"denied": 1, "success": 1}
    transfer = client.post(url + "/transfer", json={"recipient": "vault", "purpose": "Review", "location": "lab"})
    assert transfer.status_code == 201
    assert transfer.json()["transferred_from"] == "tester"
    assert item["sha256"] in transfer.json()["purpose"]
    assert client.get("/api/v1/custody/merkle-checkpoint").json()["block_count"] == 1
    assert client.get("/api/v1/investigation/audit").json()[0]["action"] == "TRANSFER"

    (settings.LIVE_EVIDENCE_DIR / f"{item['id']}.bin").write_bytes(b"tampered")
    assert client.post(url + "/verify").json()["verified"] is False
    assert client.post(url + "/analyze").status_code == 409
    assert client.post(url + "/transfer", json={"recipient": "vault", "purpose": "Review", "location": "lab"}).status_code == 409
    assert client.post("/api/v1/auth/logout").status_code == 200
    assert client.get("/api/v1/investigation/evidence").status_code == 401

def test_session_cookie_and_request_protection(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "AUTH_DATABASE", tmp_path / "secure-auth.sqlite3")
    monkeypatch.setattr(settings, "SECURE_COOKIES", True)
    create_user("securetester", "test-password-only")
    secure = TestClient(app, base_url="https://testserver", headers={"X-ForenTrace": "1"})
    response = secure.post("/api/v1/auth/login", json={"username": "securetester", "password": "test-password-only"})
    assert response.status_code == 200
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "secure" in cookie and "samesite=strict" in cookie
    assert secure.get("/api/v1/auth/me").json()["username"] == "securetester"
    assert secure.post("/api/v1/auth/logout", headers={"X-ForenTrace": ""}).status_code == 403
    assert secure.post("/api/v1/auth/logout").status_code == 200
    assert secure.get("/api/v1/auth/me").status_code == 401


def test_classic_pcap_analysis_uses_actual_packet_bytes():
    import struct
    from app.api.v1.investigation import analyze_bytes

    header = b"\xd4\xc3\xb2\xa1" + struct.pack("<HHIIII", 2, 4, 0, 0, 65535, 1)
    frame = bytes.fromhex("0000000000000000000000000800") + bytes.fromhex(
        "450000140000000040060000c0000201c6336402"
    )
    packet = struct.pack("<IIII", 1, 0, len(frame), len(frame)) + frame
    summary = analyze_bytes(header + packet, "test.pcap")["packet_summary"]
    assert summary["packets"] == 1
    assert summary["protocols"] == {"TCP": 1}
    assert dict(summary["top_ipv4_endpoints"]) == {"192.0.2.1": 1, "198.51.100.2": 1}
