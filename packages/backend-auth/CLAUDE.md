# CLAUDE.md — packages/backend-auth

認証パッケージ（`@icasu/backend-auth`）で作業する際のルール。
RFC 10017 の BFF パターンで OIDC 認可コード + PKCE フローを実装し、**設定を注入で受け取る**（`process.env` を直接読まない）。
ホスト（`apps/backend`）が `createAuth(config)` で組み立て、返ってきた Hono app を
`app.route('/auth', auth.route)` にマウントし、保護ルートで `auth.requireSession` を再利用する。

## 構成

`index.ts` と、その直接の依存（`route.ts` / `middleware.ts`）だけを `src/` 直下に置き、
それらが使う部品は `src/libs/` にまとめる。

```
src/
  index.ts        # 公開 API（createAuth / loadAuthConfigFromEnv / 型）
  route.ts        # createAuthRoute → /login /callback /logout（/me はホスト apps/backend が所有）
  route.test.ts   # 認証フロー全体の仕様（後述）
  middleware.ts   # createRequireSession（セッション検証 + アクセストークンの自動リフレッシュ）
  audit.ts        # 認証（authN）の監査イベント名の単一定義源 + auditAuth
  libs/
    config.ts     # AuthConfig 型 + loadAuthConfigFromEnv（env→config、起動時に一括検証）
    cookie.ts     # createCookies: 署名付きセッション Cookie（SameSite=Strict）と、ログイン中だけの Cookie（SameSite=Lax）
    oidc.ts       # createOidcClient: authorize URL / トークンエンドポイント / logout URL、TokenError
    jwks.ts       # createIdTokenVerifier: id_token の JWKS 検証（jose）
    pkce.ts       # PKCE verifier/challenge・state・nonce・sessionId 生成（状態なし）
    session-lifetime.ts # セッションの絶対寿命と、ログイン往復の猶予（Cookie maxAge と DynamoDB TTL の単一定義源）
    session.ts    # createSessionStore: DynamoDB 上のセッション & 一時 state ストア
    auth.test.ts  # libs 単体の仕様（後述）
    jwks.test.ts  # id_token 検証の仕様（後述）
```

## 公開 API（index.ts）

- **エントリは `index.ts` の1つだけ**（`exports` は `"."` のみ）。利用側は必ず
  `@icasu/backend-auth` から import し、`./route.ts` などの内部モジュールへ直接依存しない。
- 公開するのは `createAuth`・`loadAuthConfigFromEnv` と、型
  `AuthConfig` / `AuthEnv` / `RequireSession` / `SessionContext` のみ。個々の `create*`
  ファクトリ（cookie・oidc・session など）はパッケージ内部の実装詳細。

## 設計方針

- **設定は注入（DI）。`process.env` を直接読まない。** パッケージは `AuthConfig` を受け取る
  だけで、env の読み取り・検証はホストの責務。これにより「ホストが env を用意し忘れる」バグを
  次の2層で防ぐ:
  1. **型による強制** — `createAuth(config)` が `AuthConfig` を要求するので、配線忘れは
     コンパイルエラー。
  2. **起動時の一括検証** — ホストは `loadAuthConfigFromEnv()` を**起動時**（`apps/backend`
     の `index.ts`）に呼ぶ。不足 env は**全件まとめて**報告し、初回リクエストでは
     なくブート時に落とす。同じコードが本番（実 Cognito）とローカル（oidc-server-mock +
     DynamoDB Local）で動くのは、差分をすべて `AuthConfig` に寄せているため。必要な変数は
     ルートの `.env.example` を参照。
- **ルート定義はメソッドチェーンで書く**。`createAuthRoute` の戻り値型が `AppType` 経由で
  フロントの Hono RPC クライアントに流れるため、途中変数に分解しない（`tasks` ルートと同じ規約）。
- **ステートフルな部品は `createAuth` で1度だけ構築する**。DynamoDB クライアント（`session.ts`）
  とリモート JWKS（`jwks.ts`）は各ファクトリのクロージャに閉じ込め、リクエストごとに作らない。
- **RFC 10017 の BFF パターンのセキュリティプロファイル**。ブラウザがログイン後に使うのは不透明・署名付きの session id を載せた
  Cookie のみ（HttpOnly / SameSite=Strict / 本番は `__Host-` プレフィックス）。アクセス／
  リフレッシュ／id トークンはサーバ側（`session.ts` の DynamoDB）だけに保持する。
- **トークンのリフレッシュ**。`requireSession` は失効間近のアクセストークンを透過的に更新し、
  プロバイダがリフレッシュトークンをローテーションすれば新しい値を保存する。`invalid_grant`
  ならセッションを破棄して 401、その他の一過性エラーは rethrow（セッションは温存）。
- `session.ts` は単一テーブルを `pk` で名前空間分け（`sess#<id>` / `state#<state>`）し、
  DynamoDB TTL と読み取り時の明示チェックを併用する。**セッション寿命はログイン起点の絶対 30 日**
  （`libs/session-lifetime.ts` が単一定義源。Cookie の maxAge と DynamoDB TTL を同じ定数から導出し、
  リフレッシュでは延長しない）。
- **認証イベントは監査ログに残す**。対象はログイン成功・失敗・ログアウト・セッション無効化で、emit 口は
  `audit.ts` の `auditAuth`、action 名の単一定義源は同ファイルの `authAuditActionValues`。identity までしか
  知らないパッケージなので `auth.*` だけを所有し、role 由来の `authz.*` やデータ変更は `apps/backend` が持つ。
  `@icasu/logger` は設定注入せず直接 import する（ログは横断的関心事で、注入対象は `AuthConfig` だけ）。
  設計の根拠は [`docs/specs/logs.md`](../../docs/specs/logs.md)。

## テスト方針

**このパッケージのテストが認証機能の仕様**。DI を活かして依存にフェイクを注入し、外部境界以外は
実物を動かす（`process.env` を書き換えない）。

- `route.test.ts` — `createAuthRoute` の Hono app を実 Cookie で駆動し、login → callback →
  logout の認証フロー全体（PKCE・state・Cookie 署名・自動リフレッシュ・オープンリダイレクト防止）を
  記述する。`/me` 本体はホストが所有するため、ここでは `requireSession` を差した最小の保護プローブ
  （`/probe`）で Cookie 検証・自動リフレッシュ・ログアウト後の失効という統合挙動だけを見る。注入する
  フェイクは2つの境界のみ: セッションストア（in-memory Map）と、トークンエンドポイント / id_token 検証
  （`exchangeCode`/`refreshTokens`/`verifyIdToken` の `vi.fn()`）。
- `middleware.test.ts` — `createRequireSession` に cookie / store / oidc のフェイクを注入し、
  各分岐（Cookie 無し / セッション無し / 有効 / リフレッシュ＋ローテーション / 無効化）を
  副作用まで直接検証する。
- `libs/auth.test.ts` — PKCE 生成・authorize/logout URL 組み立て・`loadAuthConfigFromEnv`
  （完全な env の parse と、不足時の全件報告）の単体テスト。
- `libs/jwks.test.ts` — `createIdTokenVerifier` を、手元の HTTP サーバーが配る JWKS と実際に署名した
  トークンで動かし、署名・issuer・audience・nonce の照合と、時計のずれの許容幅を検証する
  （`route.test.ts` は `verifyIdToken` を差し替えるので、照合の欠落に気付けない）。
