#!/usr/bin/env node
// Prints a new VAPID key pair for Web Push. Run it on a trusted computer, copy the values into the places
// named in docs/runbooks/push-setup.md, and never commit the output.
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });

// Web Push wants the raw uncompressed point (0x04 || x || y) and the raw 32-byte private scalar.
const rawPublic = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);

console.log('VAPID_PUBLIC_KEY=' + b64url(rawPublic));
console.log('VAPID_PRIVATE_KEY=' + priv.d);
console.log('PUSH_HOOK_SECRET=' + b64url(randomBytes(32)));
console.error('\nKeep VAPID_PRIVATE_KEY and PUSH_HOOK_SECRET secret. VAPID_PUBLIC_KEY is public and also goes in VITE_VAPID_PUBLIC_KEY.');
