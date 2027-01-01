import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { createIdTokenVerifier, type IdTokenVerifier } from './jwks.ts';

const ISSUER = 'https://idp.example.com';
const CLIENT_ID = 'test-client';
const NONCE = 'expected-nonce';
const KEY_ID = 'key-1';
const ALG = 'RS256';
const NOW = Date.UTC(2027, 0, 1) / 1000;

const providerKey = await generateKeyPair(ALG);
const attackerKey = await generateKeyPair(ALG);

let server: Server;
let verifier: IdTokenVerifier;

beforeAll(async () => {
  const jwks = {
    keys: [{ ...(await exportJWK(providerKey.publicKey)), kid: KEY_ID, alg: ALG, use: 'sig' }],
  };
  // JWKS の取得も本番と同じ経路を通すため、fetch を差し替えず HTTP で配る。
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json').end(JSON.stringify(jwks));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;

  verifier = createIdTokenVerifier({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    jwksUrl: `http://127.0.0.1:${port}/jwks`,
    authorizeUrl: `${ISSUER}/authorize`,
    tokenUrl: `${ISSUER}/token`,
    clientSecret: 'unused',
    scopes: 'openid',
  });
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

// 許容幅の境界を秒単位で確かめるため、時計を止める。JWKS の
// HTTP 取得に影響しないよう、タイマーは差し替えず Date だけにする。
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('verifyIdToken', () => {
  it('accepts a valid id_token and returns its claims', async () => {
    const payload = await verifier.verifyIdToken(await signIdToken(), NONCE);

    expect(payload).toMatchObject({ sub: 'user-1', iss: ISSUER, aud: CLIENT_ID, nonce: NONCE });
  });

  it('rejects a token signed by a key that is not in the JWKS', async () => {
    const token = await signIdToken({}, attackerKey.privateKey);

    await expect(verifier.verifyIdToken(token, NONCE)).rejects.toMatchObject({
      code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
    });
  });

  it.each([
    { name: 'issuer', claim: 'iss', claims: { iss: 'https://evil.example.com' } },
    { name: 'audience', claim: 'aud', claims: { aud: 'another-client' } },
  ])('rejects a token with a different $name', async ({ claim, claims }) => {
    const token = await signIdToken(claims);

    await expect(verifier.verifyIdToken(token, NONCE)).rejects.toMatchObject({
      code: 'ERR_JWT_CLAIM_VALIDATION_FAILED',
      claim,
    });
  });

  it.each([
    { name: 'a different nonce', nonce: 'another-nonce' },
    { name: 'no nonce', nonce: undefined },
  ])('rejects a token with $name', async ({ nonce }) => {
    const token = await signIdToken({ nonce });

    await expect(verifier.verifyIdToken(token, NONCE)).rejects.toThrow('id_token nonce mismatch');
  });
});

describe('verifyIdToken clock tolerance', () => {
  it('accepts a token issued by a provider whose clock is 5 seconds ahead', async () => {
    const token = await signIdToken({ iat: NOW + 5, nbf: NOW + 5 });

    await expect(verifier.verifyIdToken(token, NONCE)).resolves.toMatchObject({ nbf: NOW + 5 });
  });

  it('rejects a token issued by a provider whose clock is 6 seconds ahead', async () => {
    const token = await signIdToken({ iat: NOW + 6, nbf: NOW + 6 });

    await expect(verifier.verifyIdToken(token, NONCE)).rejects.toMatchObject({
      code: 'ERR_JWT_CLAIM_VALIDATION_FAILED',
      claim: 'nbf',
    });
  });

  // exp はその時刻ちょうどで失効する（RFC 7519 §4.1.4）ので、猶予の 5 秒に達した時点で拒否になる。
  it('accepts a token up to 4 seconds past its expiry', async () => {
    const token = await signIdToken({ exp: NOW - 4 });

    await expect(verifier.verifyIdToken(token, NONCE)).resolves.toMatchObject({ exp: NOW - 4 });
  });

  it('rejects a token once 5 seconds have passed since its expiry', async () => {
    const token = await signIdToken({ exp: NOW - 5 });

    await expect(verifier.verifyIdToken(token, NONCE)).rejects.toMatchObject({
      code: 'ERR_JWT_EXPIRED',
    });
  });
});

function signIdToken(claims: JWTPayload = {}, key = providerKey.privateKey): Promise<string> {
  return new SignJWT({
    sub: 'user-1',
    iss: ISSUER,
    aud: CLIENT_ID,
    nonce: NONCE,
    iat: NOW,
    nbf: NOW,
    exp: NOW + 3600,
    ...claims,
  })
    .setProtectedHeader({ alg: ALG, kid: KEY_ID })
    .sign(key);
}
