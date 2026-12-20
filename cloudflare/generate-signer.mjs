import { generateKeyPairSync } from 'node:crypto';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
const publicJwk = publicKey.export({ format: 'jwk' });
process.stdout.write(JSON.stringify({
  privateKey: pkcs8.toString('base64'),
  publicKey: Buffer.from(publicJwk.x, 'base64url').toString('hex'),
}));
