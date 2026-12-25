import { Hono } from 'hono';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vite-plus/test';

import { loadAuthConfigFromEnv } from './libs/config.ts';
import { createCookies } from './libs/cookie.ts';
import { createOidcClient, TokenError } from './libs/oidc.ts';
import type { PendingAuth, SessionData, SessionStore } from './libs/session.ts';
import { type AuthEnv, createRequireSession } from './middleware.ts';
import { createAuthRoute } from './route.ts';

/**
 * 認証フローの仕様。
 *
 * `createAuthRoute` が返す Hono app を実 Cookie で駆動し、OIDC authorization-code + PKCE
 * フローをエンドツーエンドで記述する。DI で差し替えるのは2つの外部境界のみで、それ以外
 * （PKCE・state・Cookie 署名・リダイレクトの配線・リフレッシュのロジック）は実物を動かす:
 *
 *  - セッションストア → DynamoDB の代わりに in-memory の Map、
 *  - トークンエンドポイント / id_token 検証 → vi.fn() のスタブ。
 */

const ENV: Record<string, string> = {
  OIDC_ISSUER: 'http://localhost:8080/default',
  OIDC_AUTHORIZE_URL: 'http://localhost:8080/default/authorize',
  OIDC_TOKEN_URL: 'http://localhost:8080/default/token',
  OIDC_JWKS_URL: 'http://localhost:8080/default/jwks',
  OIDC_CLIENT_ID: 'local-client',
  OIDC_CLIENT_SECRET: 'local-secret',
  OIDC_SCOPES: 'openid email profile',
  AUTH_REDIRECT_URI: 'http://localhost:5001/auth/callback',
  AUTH_LOGOUT_URL:
    'http://localhost:8080/default/endsession?id_token_hint={id_token_hint}&post_logout_redirect_uri={redirect}',
  APP_BASE_URL: 'http://localhost:5001',
  COOKIE_SECRET: 'x'.repeat(32),
  SESSION_TABLE_NAME: 'sessions',
};

const config = loadAuthConfigFromEnv(ENV);

function createInMemoryStore(): SessionStore {
  const states = new Map<string, PendingAuth>();
  const sessions = new Map<string, SessionData>();
  return {
    async saveState(state, data) {
      states.set(state, data);
    },
    async consumeState(state) {
      const value = states.get(state);
      states.delete(state);
      return value;
    },
    async saveSession(id, data) {
      sessions.set(id, data);
    },
    async getSession(id) {
      return sessions.get(id);
    },
    async deleteSession(id) {
      sessions.delete(id);
    },
  };
}

// nav（login/callback/logout）と、requireSession で保護した最小プローブは cookies/store/oidc を
// 共有するので、nav の /callback が発行した Cookie をプローブがそのまま検証できる（`/me` 本体は
// ホストの apps/backend が所有するため、ここでは requireSession の統合挙動だけを見る）。
let store: SessionStore;
let authRoute: ReturnType<typeof createAuthRoute>;
let protectedRoute: Hono<AuthEnv>;
let exchangeCode: Mock;
let refreshTokens: Mock;
let verifyIdToken: Mock;

beforeEach(() => {
  exchangeCode = vi.fn();
  refreshTokens = vi.fn();
  verifyIdToken = vi.fn();

  const cookies = createCookies(config.cookie);
  store = createInMemoryStore();
  const oidc = { ...createOidcClient(config), exchangeCode, refreshTokens };
  const verifier = { verifyIdToken };
  const requireSession = createRequireSession({ cookies, store, oidc });
  authRoute = createAuthRoute({ cookies, store, oidc, verifier });
  // 保護ルートの統合挙動（Cookie 検証・自動リフレッシュ・ログアウト後の失効）を確認する最小プローブ。
  protectedRoute = new Hono<AuthEnv>()
    .use('*', requireSession)
    .get('/probe', (c) => c.json(c.get('session')));
});

/** レスポンスの Set-Cookie ヘッダから `name=value` の組を取り出す。 */
function cookieFrom(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) throw new Error('expected a Set-Cookie header');
  const [pair] = setCookie.split(';');
  if (pair === undefined) throw new Error('expected a cookie name=value pair');
  return pair;
}

/** レスポンスの Location ヘッダを URL として取り出す。 */
function locationFrom(res: Response): URL {
  const location = res.headers.get('location');
  if (!location) throw new Error('expected a Location header');
  return new URL(location);
}

/** authorize リダイレクトの URL から `state` を取り出す。 */
function stateFrom(res: Response): string {
  const state = locationFrom(res).searchParams.get('state');
  if (!state) throw new Error('expected a state param');
  return state;
}

/** /login を開始し、`state` と、開始したブラウザが持つ Cookie を返す。 */
async function startLogin(
  returnTo = '/',
  browserCookie?: string,
): Promise<{ state: string; cookie: string }> {
  const res = await authRoute.request(`/login?returnTo=${encodeURIComponent(returnTo)}`, {
    headers: browserCookie ? { cookie: browserCookie } : {},
  });
  return { state: stateFrom(res), cookie: cookieFrom(res) };
}

/** プロバイダから戻ってきたブラウザとして /callback を呼ぶ。 */
async function returnFromProvider(state: string, cookie?: string): Promise<Response> {
  return authRoute.request(`/callback?code=auth-code&state=${state}`, {
    headers: cookie ? { cookie } : {},
  });
}

/** ログインフローを完了し、署名付きセッション Cookie を返す。 */
async function authenticate(
  claims: { sub: string; email?: string },
  tokens: Partial<{
    accessToken: string;
    refreshToken: string;
    idToken: string;
    expiresIn: number;
  }> = {},
  returnTo = '/',
): Promise<string> {
  const login = await startLogin(returnTo);
  exchangeCode.mockResolvedValue({
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    idToken: 'id-token',
    expiresIn: 3600,
    ...tokens,
  });
  verifyIdToken.mockResolvedValue(claims);
  const res = await returnFromProvider(login.state, login.cookie);
  return cookieFrom(res);
}

describe('GET /login', () => {
  it('redirects to the provider with PKCE + state and remembers the return path', async () => {
    const res = await authRoute.request('/login?returnTo=%2Fdashboard');

    expect(res.status).toBe(302);
    const url = locationFrom(res);
    expect(`${url.origin}${url.pathname}`).toBe('http://localhost:8080/default/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('nonce')).toBeTruthy();
  });

  // Strict だと、クロスサイトのプロバイダから /callback へ戻る遷移で送られず、ログインできなくなる。
  it('binds the login to the browser with a short-lived HttpOnly, SameSite=Lax cookie', async () => {
    const res = await authRoute.request('/login');

    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toMatch(/^sid-login=[\w-]{43};/);
    expect(setCookie).toContain('Max-Age=600');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
  });
});

describe('GET /callback', () => {
  it('exchanges the code, verifies the id_token, sets a session cookie, and redirects to returnTo', async () => {
    const { state, cookie } = await startLogin('/dashboard');
    exchangeCode.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      idToken: 'id-token',
      expiresIn: 3600,
    });
    verifyIdToken.mockResolvedValue({ sub: 'user-1', email: 'user@example.com' });

    const res = await returnFromProvider(state, cookie);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/dashboard');
    expect(exchangeCode).toHaveBeenCalledWith('auth-code', expect.any(String));
    expect(cookieFrom(res)).toMatch(/^sid=/);
  });

  it('rejects a callback that is missing the code or state', async () => {
    const res = await authRoute.request('/callback?code=auth-code');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });

  it('rejects an unknown / already-consumed state', async () => {
    const res = await authRoute.request('/callback?code=auth-code&state=never-issued');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_state' });
  });

  describe('when the login was started in another browser (login CSRF)', () => {
    beforeEach(() => {
      exchangeCode.mockResolvedValue({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        idToken: 'id-token',
        expiresIn: 3600,
      });
      verifyIdToken.mockResolvedValue({ sub: 'someone-else' });
    });

    it('rejects a browser that has never started a login', async () => {
      const { state } = await startLogin();

      const res = await returnFromProvider(state);

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_state' });
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(exchangeCode).not.toHaveBeenCalled();
    });

    it('rejects a browser that has its own login in progress', async () => {
      const other = await startLogin();
      const own = await startLogin();

      const res = await returnFromProvider(other.state, own.cookie);

      expect(res.status).toBe(400);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(exchangeCode).not.toHaveBeenCalled();
    });
  });

  it('rejects a pending login that was saved without a browser binding', async () => {
    await store.saveState('unbound-state', {
      codeVerifier: 'verifier',
      nonce: 'nonce',
      returnTo: '/',
      loginBinding: undefined,
    });

    const res = await returnFromProvider('unbound-state');

    expect(res.status).toBe(400);
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('completes logins started in several tabs of the same browser', async () => {
    exchangeCode.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      idToken: 'id-token',
      expiresIn: 3600,
    });
    verifyIdToken.mockResolvedValue({ sub: 'user-1' });
    const first = await startLogin('/first');
    const second = await startLogin('/second', first.cookie);

    // ブラウザが送るのは、後から発行された Cookie だけになる。
    const firstRes = await returnFromProvider(first.state, second.cookie);
    const secondRes = await returnFromProvider(second.state, second.cookie);

    expect(firstRes.headers.get('location')).toBe('/first');
    expect(secondRes.headers.get('location')).toBe('/second');
  });

  describe('returnTo', () => {
    async function redirectAfterLogin(returnTo: string): Promise<string | null> {
      const { state, cookie } = await startLogin(returnTo);
      exchangeCode.mockResolvedValue({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        idToken: 'id-token',
        expiresIn: 3600,
      });
      verifyIdToken.mockResolvedValue({ sub: 'user-1' });
      const res = await returnFromProvider(state, cookie);
      return res.headers.get('location');
    }

    // 先頭が `/` でも、ブラウザの URL 解釈（`\\` の置き換え・タブと改行の除去・`.` の解決）を経ると
    // 外部サイトになる形がある。
    it.each([
      'https://evil.example/phish',
      '//evil.example/phish',
      '/\\evil.example/phish',
      '/\t/evil.example/phish',
      '/\n/evil.example/phish',
      '/\r\\evil.example/phish',
      '\t//evil.example/phish',
      '/.//evil.example/phish',
      '/tasks/..//evil.example/phish',
      'javascript:alert(1)',
    ])('refuses to redirect off-site (open-redirect guard): %j', async (returnTo) => {
      expect(await redirectAfterLogin(returnTo)).toBe('/');
    });

    it.each([
      ['/tasks?status=todo&q=a%2Fb#detail', '/tasks?status=todo&q=a%2Fb#detail'],
      ['/files?next=//evil.example', '/files?next=//evil.example'],
      ['/files/資料', '/files/%E8%B3%87%E6%96%99'],
    ])('keeps a same-origin path: %j', async (returnTo, expected) => {
      expect(await redirectAfterLogin(returnTo)).toBe(expected);
    });
  });
});

describe('protected routes (requireSession integration)', () => {
  it('exposes the session to a protected route for a valid session cookie', async () => {
    const cookie = await authenticate({ sub: 'user-1', email: 'user@example.com' });

    const res = await protectedRoute.request('/probe', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ userSub: 'user-1', email: 'user@example.com' });
  });

  it('responds 401 when no session cookie is present', async () => {
    const res = await protectedRoute.request('/probe');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('transparently refreshes an access token that is about to expire', async () => {
    // expiresIn: 0 → 保存済みのアクセストークンは最初からリフレッシュマージン内。
    const cookie = await authenticate(
      { sub: 'user-2' },
      { refreshToken: 'refresh-1', expiresIn: 0 },
    );
    refreshTokens.mockResolvedValue({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      idToken: 'id-2',
      expiresIn: 3600,
    });

    const res = await protectedRoute.request('/probe', { headers: { cookie } });

    expect(res.status).toBe(200);
    expect(refreshTokens).toHaveBeenCalledWith('refresh-1');
    expect(await res.json()).toMatchObject({ userSub: 'user-2' });
  });

  it('invalidates the session when the refresh token is rejected (invalid_grant)', async () => {
    const cookie = await authenticate(
      { sub: 'user-3' },
      { refreshToken: 'refresh-1', expiresIn: 0 },
    );
    refreshTokens.mockRejectedValue(new TokenError(400, '{"error":"invalid_grant"}'));

    const res = await protectedRoute.request('/probe', { headers: { cookie } });

    expect(res.status).toBe(401);
    // セッションは消えている: 失効と無関係なリトライでも未認証のまま。
    const retry = await protectedRoute.request('/probe', { headers: { cookie } });
    expect(retry.status).toBe(401);
  });
});

describe('GET /logout', () => {
  it('destroys the session and redirects to the provider end-session URL', async () => {
    const cookie = await authenticate({ sub: 'user-1' });

    const res = await authRoute.request('/logout', { headers: { cookie } });

    expect(res.status).toBe(302);
    const location = res.headers.get('location') ?? '';
    expect(location).toContain('/default/endsession');
    // RP-initiated logout: セッションの id_token を id_token_hint に載せる（プロバイダが
    // post_logout_redirect_uri を検証してアプリへ戻すのに要る）。
    expect(location).toContain('id_token_hint=id-token');
    // ログアウト後は同じ Cookie ではもう認証されない。
    const after = await protectedRoute.request('/probe', { headers: { cookie } });
    expect(after.status).toBe(401);
  });

  // 本番は Cookie 名に `__Host-` プレフィックスを使う（secure=true）。hono は Cookie 削除時も
  // `__Host-` 名に Secure 属性を要求し、無いと throw する。clear 側が secure を渡し忘れると
  // 本番だけログアウトが 500 になる回帰なので、プレフィックス付き構成でも通ることを固定する。
  it('clears a __Host- prefixed cookie without throwing (secure attribute is required)', async () => {
    const hostConfig = loadAuthConfigFromEnv({ ...ENV, COOKIE_NAME: '__Host-sid' });
    const cookies = createCookies(hostConfig.cookie);
    const hostStore = createInMemoryStore();
    const oidc = { ...createOidcClient(hostConfig), exchangeCode, refreshTokens };
    const route = createAuthRoute({
      cookies,
      store: hostStore,
      oidc,
      verifier: { verifyIdToken },
    });

    const login = await route.request('/login');
    exchangeCode.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      idToken: 'id-token',
      expiresIn: 3600,
    });
    verifyIdToken.mockResolvedValue({ sub: 'user-1' });
    const cookie = cookieFrom(
      await route.request(`/callback?code=auth-code&state=${stateFrom(login)}`, {
        headers: { cookie: cookieFrom(login) },
      }),
    );

    const res = await route.request('/logout', { headers: { cookie } });

    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toContain('Secure');
  });
});
