import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';

import type { AuthConfig } from './config.ts';

export interface IdTokenVerifier {
  /**
   * id_token をプロバイダの JWKS・issuer・audience に対して検証し、続けて紐付けられた
   * nonce を確認する。いずれかが一致しなければ throw する。
   */
  verifyIdToken(idToken: string, expectedNonce: string): Promise<JWTPayload>;
}

/**
 * 時刻クレーム（nbf / iat / exp）の検証で許すプロバイダとの時計のずれ。プロバイダは発行時刻を
 * nbf に入れるため、プロバイダの時計がわずかでも進んでいると、発行直後のトークンが「まだ有効でない」と
 * 拒否される（ローカルではコンテナとホストの時計のずれで実際に起きる）。id_token はコールバックで
 * 1 度だけ検証するので、数秒の幅で有効期間が延びても影響は無い。
 */
const CLOCK_TOLERANCE_SECONDS = 5;

/** id_token の verifier を組み立てる。プロバイダのリモート JWKS はキャッシュする。 */
export function createIdTokenVerifier(cfg: AuthConfig['oidc']): IdTokenVerifier {
  const jwks = createRemoteJWKSet(new URL(cfg.jwksUrl));

  return {
    async verifyIdToken(idToken, expectedNonce) {
      const { payload } = await jwtVerify(idToken, jwks, {
        issuer: cfg.issuer,
        audience: cfg.clientId,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });
      if (payload.nonce !== expectedNonce) {
        throw new Error('id_token nonce mismatch');
      }
      return payload;
    },
  };
}
