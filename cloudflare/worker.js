import { Firestore, HttpError } from './firebase.js';
import { login, logout, requireUser } from './auth.js';
import { ingest, listEvidence, analyze, verify, transfer, listAudit, listCustody, checkpoint } from './investigation.js';

function response(data, status = 200, cookie) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      ...(cookie ? { 'Set-Cookie': cookie } : {}),
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/health') return env.ASSETS.fetch(request);
    if (url.pathname === '/health') {
      const configured = Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_API_KEY && env.FIREBASE_SERVICE_ACCOUNT && env.CUSTODY_SIGNER);
      return response({ status: configured ? 'CONFIGURED' : 'CONFIGURATION_REQUIRED', storage: 'Firebase Firestore' }, configured ? 200 : 503);
    }
    try {
      if (request.method !== 'GET' && (request.headers.get('X-ForenTrace') !== '1' ||
          (request.headers.has('Origin') && request.headers.get('Origin') !== url.origin))) {
        throw new HttpError(403, 'Missing request protection');
      }
      const db = new Firestore(env);
      const route = url.pathname.replace(/^\/api\/v1/, '');
      if (route === '/auth/login' && request.method === 'POST') {
        const result = await login(request, db, env);
        return response(result.data, 200, result.cookie);
      }
      const user = await requireUser(request, db);
      if (route === '/auth/me' && request.method === 'GET') return response({ username:user.username, role:user.role });
      if (route === '/auth/logout' && request.method === 'POST') {
        const result = await logout(db, user);
        return response(result.data, 200, result.cookie);
      }
      if (route === '/investigation/evidence') {
        if (request.method === 'POST') return response(await ingest(request, db, user), 201);
        if (request.method === 'GET') return response(await listEvidence(db));
      }
      const evidenceAction = /^\/investigation\/evidence\/([a-zA-Z0-9-]+)\/(analyze|verify|transfer)$/.exec(route);
      if (evidenceAction && request.method === 'POST') {
        const [, id, action] = evidenceAction;
        if (action === 'analyze') return response(await analyze(db, id, user));
        if (action === 'verify') return response(await verify(db, id, user));
        return response(await transfer(request, db, id, user, env), 201);
      }
      if (route === '/investigation/audit' && request.method === 'GET') return response(await listAudit(db, user));
      if (route === '/custody' && request.method === 'GET') return response(await listCustody(db));
      if (route === '/custody/merkle-checkpoint' && request.method === 'GET') return response(await checkpoint(db, url.searchParams.get('block_count'), env));
      return response({ detail: 'Endpoint not found' }, 404);
    } catch (error) {
      if (error instanceof HttpError) return response({ detail: error.message }, error.status);
      if (error instanceof SyntaxError) return response({ detail: 'Invalid request data' }, 400);
      console.error('ForenTrace request failed:', error.name);
      return response({ detail: 'Request could not be completed' }, 500);
    }
  },
};
