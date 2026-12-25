import { Hono } from 'hono';

import { auditAuth } from './audit.ts';
import type { Cookies } from './libs/cookie.ts';
import type { IdTokenVerifier } from './libs/jwks.ts';
import type { OidcClient } from './libs/oidc.ts';
import {
  challengeFromVerifier,
  generateLoginBinding,
  generateNonce,
  generateSessionId,
  generateState,
  generateVerifier,
} from './libs/pkce.ts';
import { SESSION_LIFETIME_SECONDS } from './libs/session-lifetime.ts';
import type { SessionStore } from './libs/session.ts';
import { type AuthEnv } from './middleware.ts';

/** 認証（OAuth 遷移）ルートが必要とする依存。 */
export interface AuthRouteDeps {
  cookies: Cookies;
  store: SessionStore;
  oidc: OidcClient;
  verifier: IdTokenVerifier;
}

/**
 * API の OAuth 遷移ルート（`/login`・`/callback`・`/logout`）を組み立てる。
 *
 * ここはすべて**ブラウザのフルページ遷移**専用で、RPC クライアントからは呼ばない
 * （`/callback` は IdP に登録する redirect_uri）。ホストは `/auth` にマウントする。
 * 「現在のユーザー」を返す JSON API（`/me`）はホスト（apps/backend）が所有する
 * （permissions など app 固有の情報を載せるため。`requireSession` を再利用して保護する）。
 *
 * 推論された型が Hono RPC クライアント経由でフロントエンドに流れるよう、メソッドチェーンで
 * 定義する。
 */
export function createAuthRoute(deps: AuthRouteDeps) {
  const { cookies, store, oidc, verifier } = deps;

  return new Hono<AuthEnv>()
    .get('/login', async (c) => {
      const codeVerifier = generateVerifier();
      const state = generateState();
      const nonce = generateNonce();
      const returnTo = c.req.query('returnTo') ?? '/';
      // 使い回すのは、複数のタブで同時にログインを始めても、先に始めた方を失敗させないため。
      const loginBinding = cookies.readLoginBindingCookie(c) ?? generateLoginBinding();
      await store.saveState(state, { codeVerifier, nonce, returnTo, loginBinding });
      cookies.setLoginBindingCookie(c, loginBinding);
      return c.redirect(
        oidc.buildAuthorizeUrl({
          state,
          nonce,
          codeChallenge: challengeFromVerifier(codeVerifier),
        }),
      );
    })
    .get('/callback', async (c) => {
      const code = c.req.query('code');
      const state = c.req.query('state');
      if (!code || !state) {
        auditAuth('auth.login.failed', { outcome: 'failure', reason: 'missing-code-or-state' });
        return c.json({ error: 'invalid_request' }, 400);
      }
      const pending = await store.consumeState(state);
      if (!pending) {
        auditAuth('auth.login.failed', { outcome: 'failure', reason: 'unknown-state' });
        return c.json({ error: 'invalid_state' }, 400);
      }
      // state は URL に載るので、知っていることはログインを始めた本人の証明にならない。照合しないと、
      // 他人が始めたログインの続きを開かされ、その人のアカウントでログインしてしまう（ログイン CSRF）。
      const loginBinding = cookies.readLoginBindingCookie(c);
      if (!loginBinding || loginBinding !== pending.loginBinding) {
        auditAuth('auth.login.failed', { outcome: 'failure', reason: 'browser-mismatch' });
        return c.json({ error: 'invalid_state' }, 400);
      }

      // 監査のために失敗を捉えるだけで、握り潰さず再 throw する（HTTP の結果は変えない）。
      const tokens = await oidc.exchangeCode(code, pending.codeVerifier).catch((err: unknown) => {
        auditAuth('auth.login.failed', { outcome: 'failure', reason: 'token-exchange-failed' });
        throw err;
      });
      const claims = await verifier
        .verifyIdToken(tokens.idToken, pending.nonce)
        .catch((err: unknown) => {
          auditAuth('auth.login.failed', {
            outcome: 'failure',
            reason: 'id-token-verification-failed',
          });
          throw err;
        });

      const userSub = String(claims.sub);
      const sessionId = generateSessionId();
      await store.saveSession(sessionId, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        idToken: tokens.idToken,
        accessTokenExpiresAt: Math.floor(Date.now() / 1000) + tokens.expiresIn,
        // セッションの絶対失効時刻はログインのこの瞬間に確定する（リフレッシュで延長しない）。
        expiresAt: Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS,
        userSub,
        email: typeof claims.email === 'string' ? claims.email : undefined,
      });
      await cookies.setSessionCookie(c, sessionId);
      auditAuth('auth.login.succeeded', { actor: { userSub } });

      return c.redirect(safeReturnPath(pending.returnTo));
    })
    .get('/logout', async (c) => {
      const sessionId = await cookies.readSessionCookie(c);
      // RP-initiated logout の id_token_hint 用に、セッション削除前に id_token を控える。
      // プロバイダ（Duende 等）はこれで post_logout_redirect_uri を検証し、アプリへ戻す。
      let idToken: string | undefined;
      let userSub: string | undefined;
      if (sessionId) {
        const session = await store.getSession(sessionId);
        idToken = session?.idToken;
        userSub = session?.userSub;
        await store.deleteSession(sessionId);
      }
      cookies.clearSessionCookie(c);
      auditAuth('auth.logout', { actor: userSub ? { userSub } : undefined });
      return c.redirect(oidc.buildLogoutUrl(idToken));
    });
}

/**
 * ログイン後の遷移先として、同一オリジンのパスだけを通す（open-redirect ガード）。
 *
 * 文字列の先頭を見るだけでは守れない。ブラウザは `\` を `/` に置き換え、タブと改行を取り除いて
 * から解釈するので、`/<タブ>/evil.com` も外部サイトになる。そのためブラウザと同じ規則（WHATWG URL）
 * で解釈した結果で判定し、返す値も解釈後のものにする。`/.//evil.com` は解釈後のパスが
 * `//evil.com` になるので、オリジンの一致に加えてパスの形も確かめる。
 */
function safeReturnPath(returnTo: string): string {
  // 返すのはパスだけなので、基準のオリジンは実在しないものでよい。
  const base = 'http://return-path.invalid';
  if (!URL.canParse(returnTo, base)) return '/';
  const url = new URL(returnTo, base);
  if (url.origin !== base || url.pathname.startsWith('//')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}
