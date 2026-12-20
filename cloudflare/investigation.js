import { HttpError, digest, hex, utf8, now, publicData, decodeBase64 } from './firebase.js';

export const FILE_LIMIT = 128 * 1024;
const MAX_EVIDENCE = 100;
const MAX_CUSTODY = 100;
const evidenceFields = ['id', 'name', 'case_id', 'size', 'sha256', 'sha512', 'uploaded_by', 'created_at'];
const auditWrite = (db, user, action, evidenceId, detail) => {
  const id = crypto.randomUUID();
  return db.create(`audit/${id}`, { id, actor: user.username, uid: user.uid, action, evidence_id: evidenceId, detail, timestamp: now() });
};

function cleanText(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return value.trim();
}

async function boundedBytes(request) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (!Number.isFinite(contentLength) || contentLength > FILE_LIMIT) throw new HttpError(413, 'Free-tier evidence limit is 128 KiB per file');
  if (!request.body) throw new HttpError(400, 'Evidence file is empty');
  const reader = request.body.getReader();
  const bytes = new Uint8Array(FILE_LIMIT);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > FILE_LIMIT) {
        await reader.cancel();
        throw new HttpError(413, 'Free-tier evidence limit is 128 KiB per file');
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally { reader.releaseLock(); }
  if (!length) throw new HttpError(400, 'Evidence file is empty');
  return bytes.slice(0, length);
}

export async function ingest(request, db, user) {
  if (request.headers.get('content-type') !== 'application/octet-stream') throw new HttpError(415, 'Send raw evidence bytes');
  const query = new URL(request.url).searchParams;
  const name = cleanText(query.get('name'), 255, 'evidence filename');
  if (/[\\/]/.test(name)) throw new HttpError(400, 'Invalid evidence filename');
  const case_id = cleanText(query.get('case_id'), 100, 'case identifier');
  const bytes = await boundedBytes(request);
  const [sha256, sha512] = await Promise.all([digest('SHA-256', bytes), digest('SHA-512', bytes)]);
  const id = crypto.randomUUID();
  const item = { id, name, case_id, size: bytes.length, sha256, sha512, uploaded_by: user.username, created_at: now() };
  const quota = await db.get('system/evidence');
  if ((quota?.count || 0) >= MAX_EVIDENCE) throw new HttpError(507, 'Free-tier workspace contains the maximum 100 evidence files');
  await db.commit([
    db.replace('system/evidence', { count: (quota?.count || 0) + 1 }, quota?.updateTime),
    db.create(`evidence/${id}`, item),
    db.create(`evidence_bytes/${id}`, { bytes }),
    auditWrite(db, user, 'INGEST', id, sha256),
  ]);
  return item;
}

export async function listEvidence(db) {
  return (await db.list('evidence', evidenceFields, MAX_EVIDENCE)).map(publicData);
}

export async function verifiedEvidence(db, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Evidence not found');
  const [record, blob] = await Promise.all([db.get(`evidence/${id}`), db.get(`evidence_bytes/${id}`)]);
  if (!record) throw new HttpError(404, 'Evidence not found');
  if (!(blob?.bytes instanceof Uint8Array)) throw new HttpError(409, 'Evidence bytes missing');
  const bytes = blob.bytes;
  const [sha256, sha512] = await Promise.all([digest('SHA-256', bytes), digest('SHA-512', bytes)]);
  const verified = record.size === bytes.length && record.sha256 === sha256 && record.sha512 === sha512;
  return { record, bytes, verified, sha256, sha512 };
}

export async function verify(db, id, user) {
  const result = await verifiedEvidence(db, id);
  await db.commit([auditWrite(db, user, result.verified ? 'VERIFY' : 'INTEGRITY_FAILURE', id, result.sha256)]);
  return { verified: result.verified, expected_sha256: result.record.sha256,
    computed_sha256: result.sha256, computed_sha512: result.sha512, bytes: result.bytes.length, verified_at: now() };
}

function packetSummary(bytes) {
  if (bytes.length < 24) return null;
  const magic = hex(bytes.subarray(0, 4));
  const little = ['d4c3b2a1', '4d3cb2a1'].includes(magic);
  if (!little && !['a1b2c3d4', 'a1b23c4d'].includes(magic)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const link_type = view.getUint32(20, little);
  let offset = 24, packets = 0, captured_bytes = 0;
  const protocols = new Map(), endpoints = new Map();
  while (offset + 16 <= bytes.length) {
    const size = view.getUint32(offset + 8, little);
    offset += 16;
    if (size > bytes.length - offset) break;
    if (link_type === 1 && size >= 34 && bytes[offset+12] === 8 && bytes[offset+13] === 0) {
      const key = ({ 1: 'ICMP', 6: 'TCP', 17: 'UDP' })[bytes[offset+23]] || String(bytes[offset+23]);
      protocols.set(key, (protocols.get(key) || 0) + 1);
      for (const start of [offset+26, offset+30]) {
        const ip = Array.from(bytes.subarray(start, start + 4)).join('.');
        endpoints.set(ip, (endpoints.get(ip) || 0) + 1);
      }
    }
    offset += size;
    packets++;
    captured_bytes += size;
  }
  return { packets, captured_bytes, link_type, protocols: Object.fromEntries(protocols),
    top_ipv4_endpoints: [...endpoints.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20), truncated: offset !== bytes.length };
}

function csvRows(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { field += '"'; index++; }
      else quoted = !quoted;
    } else if (!quoted && char === ',') { row.push(field); field = ''; }
    else if (!quoted && char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (field || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  return { rows, malformed: Number(quoted) };
}

export function analyzeBytes(bytes, name) {
  const counts = new Uint32Array(256);
  for (const byte of bytes) counts[byte]++;
  let entropy = 0;
  for (const count of counts) if (count) { const p = count / bytes.length; entropy -= p * Math.log2(p); }
  const signatures = { '4d5a': 'DOS/PE signature', '7f454c46': 'ELF', '25504446': 'PDF', '504b0304': 'ZIP', '89504e47': 'PNG', '0a0d0d0a': 'PCAPNG' };
  const prefix = hex(bytes.subarray(0, 4));
  const packet = packetSummary(bytes);
  const text = new TextDecoder().decode(bytes);
  const strings = [];
  for (const match of text.matchAll(/[ -~]{5,}/g)) {
    strings.push(match[0].slice(0,160));
    if (strings.length === 50) break;
  }
  const result = {
    file_type: packet ? 'PCAP' : Object.entries(signatures).find(([signature]) => prefix.startsWith(signature))?.[1] || 'Unidentified',
    entropy: Math.round(entropy * 1000) / 1000,
    hex_preview: hex(bytes.subarray(0, 256)).match(/../g)?.join(' ') || '',
    printable_strings: strings,
    packet_summary: packet,
  };
  if (/\.(jsonl|csv)$/i.test(name)) {
    const outcomes = new Map();
    const add = value => { const key = String(value || 'unspecified').slice(0,80); outcomes.set(key, (outcomes.get(key) || 0) + 1); };
    let events = 0, malformed = 0;
    if (/\.jsonl$/i.test(name)) {
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid event');
          add(row.outcome || row.result || row.status || row.event);
          events++;
        } catch { malformed++; }
      }
    } else {
      const parsed = csvRows(text);
      const headers = parsed.rows.shift() || [];
      const field = ['outcome', 'response', 'status', 'rcode'].map(key => headers.indexOf(key)).find(index => index >= 0);
      malformed = parsed.malformed;
      for (const row of parsed.rows) {
        if (row.length !== headers.length) { malformed++; continue; }
        add(field === undefined ? null : row[field]); events++;
      }
    }
    result.log_summary = { events, malformed, outcomes: [...outcomes.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20) };
  }
  return result;
}

export async function analyze(db, id, user) {
  const result = await verifiedEvidence(db, id);
  await db.commit([auditWrite(db, user, result.verified ? 'ANALYZE' : 'INTEGRITY_FAILURE', id, result.sha256)]);
  if (!result.verified) throw new HttpError(409, 'Evidence integrity mismatch. Analysis declined.');
  return { evidence_id: id, sha256: result.sha256, verified: true, size: result.bytes.length, analyzed_at: now(),
    ...analyzeBytes(result.bytes, result.record.name) };
}

export async function listAudit(db, user) {
  const select = ['id','actor','action','evidence_id','detail','timestamp'];
  return (await db.list('audit', select, 100, 'timestamp', 'DESCENDING', user.role === 'admin' ? undefined : ['uid', user.uid])).map(publicData);
}

const canonical = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)));
const blockFields = ['index','timestamp','previous_block_hash','evidence_id','evidence_name','transferred_from','transferred_to','purpose','location'];
const blockPayload = record => Object.fromEntries(blockFields.map(key => [key, record[key]]));

async function signBlock(record, env) {
  if (!env.CUSTODY_SIGNER) throw new HttpError(503, 'Custody signing key is not configured');
  const { privateKey, publicKey } = JSON.parse(env.CUSTODY_SIGNER);
  const key = await crypto.subtle.importKey('pkcs8', decodeBase64(privateKey), 'Ed25519', false, ['sign']);
  const signature = hex(await crypto.subtle.sign('Ed25519', key, utf8(record.block_hash)));
  return { cryptographic_signature: `SIG:ed25519:${signature}`, signing_public_key: publicKey,
    witness_key: `SOFTWARE_ED25519_${publicKey.slice(0,8)}` };
}

export async function listCustody(db) {
  return (await db.list('custody', undefined, MAX_CUSTODY, 'index')).map(publicData);
}

export async function transfer(request, db, id, user, env) {
  const payload = await request.json();
  const recipient = cleanText(payload.recipient, 200, 'recipient');
  const purpose = cleanText(payload.purpose, 1000, 'purpose');
  const location = cleanText(payload.location, 200, 'location');
  const result = await verifiedEvidence(db, id);
  if (!result.verified) {
    await db.commit([auditWrite(db, user, 'INTEGRITY_FAILURE', id, result.sha256)]);
    throw new HttpError(409, 'Evidence integrity mismatch. Transfer declined.');
  }
  const head = await db.get('system/custody');
  const index = (head?.index || 0) + 1;
  if (index > MAX_CUSTODY) throw new HttpError(507, 'Free-tier custody limit reached');
  const block = {
    index, id: `CUST-${String(index).padStart(3,'0')}`, record_number: `CC-${String(index).padStart(4,'0')}`, timestamp: now(),
    previous_block_hash: head?.block_hash || '0'.repeat(64), evidence_id: id, evidence_name: result.record.name,
    transferred_from: user.username, transferred_to: recipient, location, purpose: `${purpose}\nSHA-256: ${result.sha256}`,
  };
  block.block_hash = await digest('SHA-256', utf8(canonical(blockPayload(block))));
  Object.assign(block, await signBlock(block, env), { integrity_verified: true });
  await db.commit([
    db.replace('system/custody', { index, block_hash: block.block_hash }, head?.updateTime),
    db.create(`custody/${block.id}`, block),
    auditWrite(db, user, 'TRANSFER', id, block.block_hash),
  ]);
  return block;
}

export async function merkleRoot(hashes) {
  if (!hashes.length) return null;
  let level = [...hashes];
  while (level.length > 1) {
    const pairs = [];
    for (let index = 0; index < level.length; index += 2) pairs.push(digest('SHA-256', utf8(level[index] + (level[index + 1] || level[index]))));
    level = await Promise.all(pairs);
  }
  return level[0];
}

export async function checkpoint(db, count, env) {
  const records = (await listCustody(db)).reverse();
  if (count === null) count = records.length;
  else count = Number(count);
  if (!Number.isInteger(count) || count < 1 || count > records.length) throw new HttpError(404, 'Custody checkpoint unavailable');
  const prefix = records.slice(0, count);
  const computed = await Promise.all(prefix.map(record => digest('SHA-256', utf8(canonical(blockPayload(record))))));
  if (!env.CUSTODY_SIGNER) throw new HttpError(503, 'Custody signing key is not configured');
  const { publicKey } = JSON.parse(env.CUSTODY_SIGNER);
  const rawKey = Uint8Array.from(publicKey.match(/../g), byte => Number.parseInt(byte,16));
  const publicCryptoKey = await crypto.subtle.importKey('raw', rawKey, 'Ed25519', false, ['verify']);
  const signatures = await Promise.all(prefix.map(record => {
    const signature = record.cryptographic_signature?.match(/^SIG:ed25519:([0-9a-f]{128})$/i)?.[1];
    if (record.signing_public_key !== publicKey || !signature) return false;
    return crypto.subtle.verify('Ed25519', publicCryptoKey, Uint8Array.from(signature.match(/../g), byte => Number.parseInt(byte,16)), utf8(record.block_hash));
  }));
  let previous = '0'.repeat(64);
  for (const [index, record] of prefix.entries()) {
    if (record.index !== index+1 || record.previous_block_hash !== previous || record.block_hash !== computed[index] || !signatures[index]) {
      throw new HttpError(409, 'Custody ledger integrity failure');
    }
    previous = record.block_hash;
  }
  return { root_hash: await merkleRoot(computed), block_count: count };
}
