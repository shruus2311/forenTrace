import test from 'node:test';
import assert from 'node:assert/strict';
import { ingest, analyze, verify, transfer, checkpoint, listEvidence, analyzeBytes } from './investigation.js';
import { requireUser, login, logout } from './auth.js';
import { hex, encodeBytes } from './firebase.js';

class MemoryFirestore {
  rows = new Map();
  sequence = 0;
  async get(path) { return this.rows.get(path) || null; }
  create(path, data) { return { path, data, expected: null }; }
  replace(path, data, expected) { return { path, data, expected: expected || null }; }
  remove(path, expected) { return { path, expected, delete: true }; }
  async commit(writes) {
    for (const write of writes) {
      const current = await this.get(write.path);
      if ((current?.updateTime || null) !== write.expected) throw new Error('Conflict');
    }
    for (const write of writes) {
      if (write.delete) this.rows.delete(write.path);
      else this.rows.set(write.path, { ...write.data, updateTime: String(++this.sequence) });
    }
  }
  async list(collection, select, limit, order = 'created_at', direction = 'DESCENDING', where) {
    return [...this.rows.entries()].filter(([path, data]) => path.startsWith(collection + '/') && (!where || data[where[0]] === where[1]))
      .map(([, data]) => data)
      .sort((a,b) => (a[order] < b[order] ? -1 : a[order] > b[order] ? 1 : 0) * (direction === 'DESCENDING' ? -1 : 1))
      .slice(0,limit);
  }
}

test('Firebase membership, authenticated session and logout', async () => {
  const db = new MemoryFirestore();
  await db.commit([db.create('investigators/alice',{active:true,role:'investigator'})]);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ localId:'alice', email:'alice@example.com' });
    const request = new Request('https://example.com/api/v1/auth/login',{method:'POST',body:JSON.stringify({username:'alice@example.com',password:'test-only'})});
    const signedIn = await login(request,db,{FIREBASE_API_KEY:'test'});
    const cookie = signedIn.cookie.split(';')[0];
    const authenticated = new Request('https://example.com/api/v1/auth/me',{headers:{Cookie:cookie}});
    const user = await requireUser(authenticated,db);
    assert.equal(user.username,'alice@example.com');
    assert.match(signedIn.cookie,/HttpOnly; Secure; SameSite=Strict/);
    await logout(db,user);
    await assert.rejects(requireUser(authenticated,db), /expired/);
  } finally { globalThis.fetch = originalFetch; }
});

test('live evidence, integrity, signed custody and historical checkpoint', async () => {
  const db = new MemoryFirestore();
  const pair = await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
  const privateKey = new Uint8Array(await crypto.subtle.exportKey('pkcs8',pair.privateKey));
  const publicKey = hex(await crypto.subtle.exportKey('raw',pair.publicKey));
  const env = { CUSTODY_SIGNER: JSON.stringify({ privateKey:encodeBytes(privateKey), publicKey }) };
  const user = { uid:'alice',username:'alice@example.com',role:'admin' };
  const data = new TextEncoder().encode('{"event":"login","result":"denied"}\n');
  const item = await ingest(new Request('https://example.com/api/v1/investigation/evidence?name=auth.jsonl&case_id=TEST',{
    method:'POST',headers:{'Content-Type':'application/octet-stream'},body:data,
  }),db,user);
  assert.equal((await listEvidence(db)).length,1);
  assert.equal((await verify(db,item.id,user)).verified,true);
  assert.deepEqual((await analyze(db,item.id,user)).log_summary.outcomes,[['denied',1]]);
  const request = () => new Request('https://example.com/',{method:'POST',body:JSON.stringify({recipient:'vault',purpose:'review',location:'lab'})});
  const block = await transfer(request(),db,item.id,user,env);
  assert.match(block.cryptographic_signature,/^SIG:ed25519:[a-f0-9]{128}$/);
  const initial = await checkpoint(db,null,env);
  await transfer(request(),db,item.id,user,env);
  assert.deepEqual(await checkpoint(db,1,env),initial);
  assert.equal((await checkpoint(db,null,env)).block_count,2);
  const blob = db.rows.get(`evidence_bytes/${item.id}`);
  blob.bytes[0] ^= 1;
  assert.equal((await verify(db,item.id,user)).verified,false);
  await assert.rejects(analyze(db,item.id,user),/integrity mismatch/);
  await assert.rejects(transfer(request(),db,item.id,user,env),/integrity mismatch/);
  db.rows.get('custody/CUST-001').purpose = 'changed';
  await assert.rejects(checkpoint(db,1,env),/ledger integrity failure/);
});

test('CSV outcomes and binary classification', () => {
  const text = new TextEncoder().encode('query,response\n"foo,bar",NXDOMAIN\nfoo,NOERROR\n');
  assert.deepEqual(analyzeBytes(text,'dns.csv').log_summary.outcomes,[['NXDOMAIN',1],['NOERROR',1]]);
  assert.equal(analyzeBytes(Uint8Array.of(0x4d,0x5a,0,0),'test.exe').file_type,'DOS/PE signature');
});
