# CLAUDE.md — apps/frontend

フロントエンド（React + Vite + Tailwind v4 + shadcn/ui）で作業する際のルール。

## アーキテクチャ: Feature-Sliced Design (FSD v2.1)

`src` は **FSD v2.1** に従う。コードの置き場所・public API・import 境界を判断するときは
`feature-sliced-design` skill（`.claude/skills/feature-sliced-design/`）を参照すること。

### レイヤー（上位 → 下位）

```
app/        # エントリ・providers・ルーティング・ルートレイアウト（main.tsx, router.tsx, routes/, routeTree.gen.ts, app-layout.tsx, styles/）
pages/      # ルート単位の画面（例: pages/tasks, pages/users）
widgets/    # 複数 feature/entity を束ねる大きな UI ブロック（例: app-header, app-sidebar）
features/   # ユーザー操作・ユースケース
entities/   # ビジネスエンティティ
shared/     # 横断的に再利用する基盤（ui/ lib/ api/ など、ビジネス非依存）
```

### ルーティング（TanStack Router / file-based routing）

ルーティングは **app レイヤーの責務**。**file-based routing（flat routes）** を採用する。ルートが増えても 1 ファイルが肥大化せず破綻しにくい。

**配置（FSDでどこに書くか）**

- ルート定義ファイルは `app/routes/*.tsx`。トップレベルに `src/routes/`（FSD 非レイヤー）は**作らない**。`tanstackRouter` プラグインで `routesDirectory` と `generatedRouteTree` を `app/` 配下に向ける（`vite.config.ts`）。
- 生成物 `app/routeTree.gen.ts` は手で触らない。コミットはするが lint/fmt/steiger の対象外（各設定で除外済み。生成を待たずに `vp check` の型チェックと CI が通るよう commit する）。
- `app/router.tsx` は生成 `routeTree` を `createRouter` に束ねるだけの薄い層（テスト互換のため `routeTree` を re-export）。
- ルートルート `app/routes/__root.tsx` → `app/app-layout.tsx` は providers と認証ゲートだけを供給する。見た目のシェル（ヘッダー/サイドナビ）は pathless レイアウト `_app` が持つ。

**ルートファイルは薄く保つ**。`createFileRoute(...)` で `component` に `@/pages/*` の public API を渡すだけ。データ取得・画面ロジックは pages に置く。

**flat routes 命名規約**（`.` 区切りでパスを表現。子を持つ葉は `*.index.tsx`、`tasks.tsx` のような中間レイアウトは作らない。同じ画面を複数の URL で共有するときは、下記 `_app._tasks` のように pathless レイアウトにする）

pathless レイアウト（`_` 始まり）を重ねてある。**`_app` が全認証ユーザー共通のシェル**（サイドナビ + ヘッダー）で、**`_app._admin` は `AdminGuard` だけを持つ内側のゲート**。member も入れる画面は `_app` 直下に置く。**`_app._tasks` は一覧と詳細を並べるタスク画面そのもの**で、選択を切り替えても一覧の状態（ページと、広い画面ではスクロール位置）を保つために親が描画し、子の葉は URL の宣言だけを持つ。URL には `_app` / `_admin` / `_tasks` は現れない。

| URL                   | ファイル                                     | route id                          |
| --------------------- | -------------------------------------------- | --------------------------------- |
| `/`                   | `routes/_app.index.tsx`（`/tasks` へ転送）   | `/_app/`                          |
| `/files`              | `routes/_app.files.tsx`（+ `.lazy.tsx`）     | `/_app/files`                     |
| `/tasks`              | `routes/_app._tasks.tasks.index.tsx`         | `/_app/_tasks/tasks/`             |
| `/tasks/new`          | `routes/_app._admin.tasks.new.tsx`           | `/_app/_admin/tasks/new`          |
| `/tasks/$taskId`      | `routes/_app._tasks.tasks.$taskId.index.tsx` | `/_app/_tasks/tasks/$taskId/`     |
| `/tasks/$taskId/edit` | `routes/_app._admin.tasks.$taskId.edit.tsx`  | `/_app/_admin/tasks/$taskId/edit` |
| `/users`              | `routes/_app._admin.users.index.tsx`         | `/_app/_admin/users/`             |
| `/users/$userId`      | `routes/_app._admin.users.$userId.index.tsx` | `/_app/_admin/users/$userId/`     |
| `/users/$userId/edit` | `routes/_app._admin.users.$userId.edit.tsx`  | `/_app/_admin/users/$userId/edit` |

**role ごとに別の画面を作らない。** 同じ対象は 1 つの画面にまとめ、書き込みの導線（作成・編集・削除）を `hasPermission(session, '<対象>:write')` で出し分ける（例: `/tasks`・`/files`）。画面ごと見せないものはサイドメニューの項目を落とし（`widgets/app-sidebar` が各項目の表示条件を宣言する）、到達性は上記 `_app._admin` で閉じる。実際の門番はサーバ側 RBAC の 403。

**ルート追加の手順**: ① `app/routes/` に薄いルートファイルを足す → ② 画面実体は `@/pages/*` に作り public API を import → ③ `vp run dev`（または `vp run build`）で `routeTree.gen.ts` が再生成される。

**path params は route ファイルで取り出し、pages には prop で渡す**。pages（下位レイヤー）が
`useParams({ from: '<route id>' })` で自分の route id を知るのは、app 層（ルーティング）への
依存の逆流であり、そのページを別 path で再利用できなくする。route ファイル（app 層）側で
`Route.useParams()`（`Route` に紐づくので `from` 文字列が不要・型安全）から取り出し、page には
値を prop で注入する。

```tsx
// app/routes/_app._admin.users.$userId.index.tsx（app 層 — ここだけが path を知る）
export const Route = createFileRoute('/_app/_admin/users/$userId/')({ component: RouteComponent });

function RouteComponent() {
  const { userId } = Route.useParams();
  return <UserDetailPage userId={userId} />;
}
```

```tsx
// pages/user-detail/ui/user-detail-page.tsx（下位 — path を知らず、prop 駆動）
export function UserDetailPage({ userId }: { userId: string }) {
  /* ... */
}
```

### ルール

- **import は下位レイヤー方向のみ**（例: `pages` → `features`/`entities`/`shared`。逆流禁止）。違反は `vp run steiger` が検出する。
- **slice は public API 経由で import する**。slice 直下の `index.ts` で公開し、`@/pages/tasks` のように index から import する（深い相対 import を slice 外から行わない）。
- `shared` はセグメント単位（`@/shared/ui/button`, `@/shared/lib/utils`, `@/shared/api`）で import する（`steiger.config.mjs` で `shared` の public-api ルールは緩和済み）。
- パスエイリアスは `@/*` → `src/*`（`tsconfig.json` / `vite.config.ts`）。
- shadcn コンポーネントは `src/shared/ui/` に置く（`components.json` の alias 設定済み。`shadcn add` の出力先も `shared/ui`）。追加は `vp dlx shadcn@latest add <component>`。プリミティブは **Base UI** を使う（`components.json` で設定済み）。
- 「まず単純に、必要になってから抽出する」。entities 層を最初から無理に作らない。判断は skill の reference を参照。

## バックエンド連携（型とフォーム検証）

バックエンドへの依存は **`AppType`（Hono RPC 型）一本**に集約する。backend の内部モジュール
（zod 検証スキーマなど）を **runtime import しない**（`@icasu/backend/schema` のような参照は禁止。
drizzle/DB 層まで越境して bundle に漏れる）。

- **ペイロード/レスポンスの型は RPC から取り出す**。`InferResponseType` / `InferRequestType`
  を使い、`shared/api` の `client` から導出する。型は entities または利用スライス側に置く。

  ```ts
  import type { InferRequestType, InferResponseType } from 'hono/client';
  type Task = InferResponseType<typeof client.tasks.$get, 200>[number];
  type CreateTaskInput = InferRequestType<typeof client.tasks.$post>['json'];
  ```

- **クライアント側のフォーム検証は、各フォームが自前の検証スキーマを持つ**。backend の
  検証スキーマを共有・import しない。理由: サーバ検証（信頼できない入力の門番）とフォーム検証
  （送信前の即時 UX）は目的が別で、`datetime-local` 変換・空文字→null・`defaultValues` など
  フォーム固有の関心はどのみちフロントにしか無い。ペイロード形状のサーバ一致は上記 RPC 型が担保し、
  サーバは受信時に必ず独立に再検証する（フロント検証は信頼の根拠にしない）。
- 置き場所: フォーム検証スキーマはそのスライスの `model/` に置く（例:
  `features/task-form/model/schema.ts`）。UI からは相対 import で使う。

## SVAR ウィジェットの表示状態（例: `/files`）

一部のウィジェット（`widgets/file-manager` 等）は自前のストアを持つ外部ライブラリ
（SVAR File Manager）をラップする。この種のウィジェットでは以下を守る。

- **ウィジェットのストアを表示状態の唯一の源にする**。TanStack Query と二重管理しない。
- ウィジェットが要求する id（パス文字列等）とサーバの実体（uuid・楽観ロックの版）が食い違う場合は、
  ウィジェットの要素に `uuid` / `version` を追加プロパティとして載せて運ぶ（サーバは id 変換の都合を
  知らなくてよい）。
- ミューテーション成功時はサーバが返した最新の版をストアへ書き戻す。失敗時は自前でロールバックを
  書かず、対象を再取得してストアへ供給し直す。
- ライブラリとの intercept 配線（`widgets/<name>/model/`）は、ライブラリの `api` を抽象した最小限の
  インタフェースを受け取る関数として書く。ライブラリ本体を使わずに単体テストできるようにするため
  （`widgets/file-manager/model/handlers.test.ts` が実例）。

## アーキテクチャ検査（steiger）

`steiger`（`@feature-sliced/steiger-plugin`）が FSD 違反を検出する。設定は `steiger.config.mjs`。
pre-commit と CI で実行される（ルートから `vp run steiger`）。開発中の常駐監視は `vp run steiger:watch`。

## コマンド（このパッケージ内から）

| 目的                | コマンド                                  |
| ------------------- | ----------------------------------------- |
| 開発サーバ          | `vp run dev`                              |
| ビルド / プレビュー | `vp run build` / `vp run preview`         |
| 型チェック / テスト | `vp check` / `vp test`                    |
| FSD 検査 / 常駐監視 | `vp run steiger` / `vp run steiger:watch` |
