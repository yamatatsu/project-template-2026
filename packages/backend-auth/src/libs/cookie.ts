import type { Context } from 'hono';
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from 'hono/cookie';

import type { AuthConfig } from './config.ts';
import { LOGIN_LIFETIME_SECONDS, SESSION_LIFETIME_SECONDS } from './session-lifetime.ts';

/** Cookie 設定に束縛された、セッション Cookie とログイン中だけの Cookie のヘルパー。 */
export interface Cookies {
  setSessionCookie(c: Context, sessionId: string): Promise<void>;
  /** 署名付き session id を読み取り検証する。存在しない／改竄されている場合は `undefined`。 */
  readSessionCookie(c: Context): Promise<string | undefined>;
  clearSessionCookie(c: Context): void;
  /** この `state` のログインを始めたブラウザだという印を、callback に戻るまでの間だけ持たせる。 */
  setLoginCookie(c: Context, state: string): void;
  hasLoginCookie(c: Context, state: string): boolean;
  clearLoginCookie(c: Context, state: string): void;
}

/**
 * Cookie のヘルパーを組み立てる。
 *
 * セッション Cookie が持つのは不透明な署名付き session id のみで、トークンは決して載せない。RFC 10017 の
 * BFF パターンのセキュリティプロファイル（§6.1.3.2）に従う:
 * HttpOnly、Secure（本番）、SameSite=Strict、Path=/、Domain 属性なし、そして `__Host-`
 * 名前プレフィックス（本番。`COOKIE_NAME`/`COOKIE_SECURE` を参照）。
 *
 * ここで SameSite=Strict にしても安全な理由: この Cookie が送られるのは同一オリジンの
 * SPA→API リクエスト（API 呼び出しとログアウトのナビゲーション）だけで、クロスサイトの
 * IdP→/auth/callback リダイレクトの時点ではまだ存在しない — callback が発行するのだから、
 * Strict がログインフローを妨げることはない。
 *
 * ログイン中だけの Cookie は、その IdP→/auth/callback の遷移で送られる必要があるので
 * SameSite=Lax にする。`state` ごとに名前を分けるのは、複数のタブで同時にログインを始めても
 * 上書きし合わないようにするため。
 */
export function createCookies(cfg: AuthConfig['cookie']): Cookies {
  // 接頭辞にセッション Cookie の名前を使い、`__Host-` の保護と worktree ごとの名前の分離を引き継ぐ。
  const loginCookieName = (state: string) => `${cfg.name}-login-${state}`;

  return {
    async setSessionCookie(c, sessionId) {
      await setSignedCookie(c, cfg.name, sessionId, cfg.secret, {
        httpOnly: true,
        secure: cfg.secure,
        sameSite: 'Strict',
        path: '/',
        // セッション本体（DynamoDB の TTL）と同じ絶対寿命。Cookie だけ長い/短いという非対称を作らない。
        maxAge: SESSION_LIFETIME_SECONDS,
      });
    },
    async readSessionCookie(c) {
      const value = await getSignedCookie(c, cfg.secret, cfg.name);
      return value === false ? undefined : value;
    },
    clearSessionCookie(c) {
      // `__Host-` プレフィックス付きの Cookie は削除（= maxAge:0 の Set-Cookie）でも
      // Secure 属性が必須。hono は名前を見て検証し、secure を渡さないと throw するため、
      // set 側と同じく cfg.secure を渡す（本番の `__Host-sid` で 500 になるのを防ぐ）。
      deleteCookie(c, cfg.name, { path: '/', secure: cfg.secure });
    },
    setLoginCookie(c, state) {
      setCookie(c, loginCookieName(state), '1', {
        httpOnly: true,
        secure: cfg.secure,
        sameSite: 'Lax',
        path: '/',
        maxAge: LOGIN_LIFETIME_SECONDS,
      });
    },
    hasLoginCookie(c, state) {
      return getCookie(c, loginCookieName(state)) !== undefined;
    },
    clearLoginCookie(c, state) {
      deleteCookie(c, loginCookieName(state), { path: '/', secure: cfg.secure });
    },
  };
}
