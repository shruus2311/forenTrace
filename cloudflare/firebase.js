export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const encoder = new TextEncoder();
export const utf8 = value => encoder.encode(value);
export const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
export const digest = async (algorithm, data) => hex(await crypto.subtle.digest(algorithm, data));
export const now = () => new Date().toISOString();
export const base64url = data => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const decodeBase64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));

export function encodeBytes(bytes) {
  let result = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(result);
}

let accessToken;
let tokenExpiry = 0;
let tokenIdentity;
async function googleToken(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new HttpError(503, 'Firebase service credentials are not configured');
  if (tokenIdentity === env.FIREBASE_SERVICE_ACCOUNT && accessToken && Date.now() < tokenExpiry - 60000) return accessToken;
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const privateKey = decodeBase64(account.private_key.replace(/-----[^-]+-----|\s/g, ''));
  const key = await crypto.subtle.importKey('pkcs8', privateKey, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const seconds = Math.floor(Date.now() / 1000);
  const header = base64url(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = base64url(utf8(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: seconds,
    exp: seconds + 3600,
  })));
  const assertion = `${header}.${claims}`;
  const signature = base64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(assertion)));
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${assertion}.${signature}`,
    }),
  });
  if (!response.ok) throw new HttpError(503, 'Firebase service authentication failed');
  const token = await response.json();
  accessToken = token.access_token;
  tokenExpiry = Date.now() + token.expires_in * 1000;
  tokenIdentity = env.FIREBASE_SERVICE_ACCOUNT;
  return accessToken;
}

function encode(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (value instanceof Uint8Array) return { bytesValue: encodeBytes(value) };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: fields(value) } };
}

function fields(value) {
  return Object.fromEntries(Object.entries(value).map(([key, val]) => [key, encode(val)]));
}

function decode(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('bytesValue' in value) return decodeBase64(value.bytesValue);
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decode);
  if ('mapValue' in value) return unpack(value.mapValue.fields || {});
  if ('timestampValue' in value) return value.timestampValue;
  throw new Error('Unsupported Firestore field');
}
const unpack = data => Object.fromEntries(Object.entries(data || {}).map(([key, val]) => [key, decode(val)]));
const document = doc => ({ ...unpack(doc.fields), updateTime: doc.updateTime, documentId: doc.name.split('/').at(-1) });

export class Firestore {
  constructor(env) {
    if (!env.FIREBASE_PROJECT_ID || !/^[a-z][a-z0-9-]{4,29}$/.test(env.FIREBASE_PROJECT_ID)) throw new HttpError(503, 'Firebase project is not configured');
    this.env = env;
    this.root = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
    this.url = `https://firestore.googleapis.com/v1/${this.root}`;
  }

  async request(path, method = 'GET', body, allowMissing = false) {
    const token = await googleToken(this.env);
    const response = await fetch(this.url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      if (response.status === 409 || result.error?.status === 'FAILED_PRECONDITION' || result.error?.status === 'ALREADY_EXISTS') {
        throw new HttpError(409, 'Concurrent update detected. Retry the operation.');
      }
      if (response.status === 429) throw new HttpError(503, 'Firebase quota temporarily exceeded');
      throw new HttpError(503, 'Firebase storage request failed');
    }
    return response.status === 204 ? null : response.json();
  }

  async get(path) {
    const result = await this.request('/' + path, 'GET', undefined, true);
    return result ? document(result) : null;
  }

  create(path, data) {
    return { update: { name: `${this.root}/${path}`, fields: fields(data) }, currentDocument: { exists: false } };
  }

  replace(path, data, updateTime) {
    return { update: { name: `${this.root}/${path}`, fields: fields(data) },
      currentDocument: updateTime ? { updateTime } : { exists: false } };
  }

  remove(path, updateTime) {
    return { delete: `${this.root}/${path}`, ...(updateTime ? { currentDocument: { updateTime } } : {}) };
  }

  async commit(writes) {
    return this.request(':commit', 'POST', { writes });
  }

  async list(collection, select, limit = 100, orderField = 'created_at', direction = 'DESCENDING', where) {
    const structuredQuery = {
      from: [{ collectionId: collection }],
      ...(select ? { select: { fields: select.map(fieldPath => ({ fieldPath })) } } : {}),
      ...(where ? { where: { fieldFilter: { field: { fieldPath: where[0] }, op: 'EQUAL', value: encode(where[1]) } } } : {}),
      orderBy: [{ field: { fieldPath: orderField }, direction }],
      limit,
    };
    const result = await this.request(':runQuery', 'POST', { structuredQuery });
    return result.filter(row => row.document).map(row => document(row.document));
  }
}

export function publicData(doc) {
  const { updateTime, documentId, bytes, ...data } = doc;
  return data;
}
