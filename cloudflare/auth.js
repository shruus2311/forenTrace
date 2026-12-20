import { HttpError, digest, utf8, now, base64url, publicData } from './firebase.js';

const sessionCookie = 'forentrace_cloud_session';
const sessionTtl = 3600;

function sessionId(request) {
  const raw = request.headers.get('Cookie')?.split(';').map(item => item.trim()).find(item => item.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1);
  return raw && /^[A-Za-z0-9_-]{43}$/.test(raw) ? raw : null;
}

export async function requireUser(request, db) {
  const token = sessionId(request);
  if (!token) throw new HttpError(401, 'Authentication required');
  const id = await digest('SHA-256', utf8(token));
  const session = await db.get(`sessions/${id}`);
  if (!session || session.expires <= Date.now()) throw new HttpError(401, 'Session expired');
  const member = await db.get(`investigators/${session.uid}`);
  if (!member || member.active !== true || !['investigator', 'admin'].includes(member.role)) {
    throw new HttpError(401, 'Investigator access is inactive');
  }
  return { username: session.email, role: member.role, uid: session.uid, session: id, sessionUpdate: session.updateTime };
}

export async function login(request, db, env) {
  if (!env.FIREBASE_API_KEY) throw new HttpError(503, 'Firebase Authentication is not configured');
  const { username, password } = await request.json();
  if (typeof username !== 'string' || typeof password !== 'string' || username.length > 254 || password.length > 128 || !username.includes('@')) {
    throw new HttpError(400, 'Use your investigator email and password');
  }
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: username.trim().toLowerCase(), password, returnSecureToken: true }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    if (response.status === 429 || result.error?.message === 'TOO_MANY_ATTEMPTS_TRY_LATER') throw new HttpError(429, 'Too many sign-in attempts. Try again later.');
    throw new HttpError(401, 'Invalid investigator credentials');
  }
  const account = await response.json();
  const member = await db.get(`investigators/${account.localId}`);
  if (!member || member.active !== true || !['investigator', 'admin'].includes(member.role)) throw new HttpError(403, 'Investigator access is not provisioned');
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digest('SHA-256', utf8(token));
  const writes = [db.create(`sessions/${tokenHash}`, {
    uid: account.localId, email: account.email, expires: Date.now() + sessionTtl * 1000,
    created_at: now(),
  })];
  const previous = sessionId(request);
  if (previous) {
    const previousHash = await digest('SHA-256', utf8(previous));
    const session = await db.get(`sessions/${previousHash}`);
    if (session) writes.push(db.remove(`sessions/${previousHash}`, session.updateTime));
  }
  await db.commit(writes);
  return {
    data: { username: account.email, role: member.role },
    cookie: `${sessionCookie}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${sessionTtl}`,
  };
}

export async function logout(db, user) {
  await db.commit([db.remove(`sessions/${user.session}`, user.sessionUpdate)]);
  return { data: { signed_out: true }, cookie: `${sessionCookie}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` };
}
