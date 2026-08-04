# 実装計画 0002 — ファイル機能の member 公開と共通サイドメニュー

- ステータス: **実装済み**。設計の生きた記述は
  [`apps/frontend/CLAUDE.md`](../../apps/frontend/CLAUDE.md)「ルーティング」と
  [`docs/specs/file-storage.md`](../specs/file-storage.md)「認可」へ転記済み（本ドキュメントは
  実装当時の計画として残す）。
- 対象: `apps/frontend`。加えて `apps/backend/src/authorization.ts` の 1 行（下記）
- **実装時の計画からの変更（その 2・§3.1 と §7-3 の破棄）**: member にも `file:write` を与えた。
  §3.1 は「member は read-only。backend は触らない」としていたが、ツリーは全員共有の 1 本で
  行レベル認可を持たない以上（0001 §1「やらない」）、閲覧できる相手に編集を禁じる理由が無いと
  判断した。`rolePermissions.member` に `file:write` を足すだけで、フロントの permission 分岐は
  そのまま追随する（§7-3 が予告したとおり）。read-only 経路のコードとテストは残してあり、
  `file:write` を持たない role が増えたときにそのまま効く。
- **実装時の計画からの変更**: SVAR の `readonly` はメニュー項目と「Add New」ボタンしか落とさず、
  **ドラッグ＆ドロップのアップロード領域が残る**ことが分かった（v2.6.0 のソースで確認。§7-1）。
  §3.4 は「intercept 配線は readonly でも張ったままにする」としていたが、書き込みアクション
  （`create-file` / `rename-file` / `move-files` / `delete-files`）だけは readonly のとき
  キャンセル（`() => false`）に差し替えた。判定は `widgets/file-manager` の配線に閉じ、
  `model/handlers.ts` には permission 分岐を持ち込んでいない。
- 先行計画: [`0000-authz-simple-rbac.md`](0000-authz-simple-rbac.md)（RBAC）・
  [`0001-file-manager-s3.md`](0001-file-manager-s3.md)（ファイル管理。§9.1 で「member は `/files` に
  到達できない」を既知の割り切りとしていた。本計画がそれを解消する）
- 関連仕様: [`docs/specs/file-storage.md`](../specs/file-storage.md)

このドキュメントは実装者が他の文脈を知らなくても着手できるよう、**現状・設計判断・手順・受け入れ条件**を
自己完結で書いてある。

---

## 1. 目的

1. **ファイル機能を member に公開する。** member は `/files` でツリーの閲覧・検索・ダウンロード・
   プレビューができる（計画時は書き込みを admin のみとしていた。§3.1 → 実装時に member へも開いた。
   冒頭「実装時の計画からの変更（その 2）」）。
2. **サイドメニューを member 画面にも表示する。** 現在サイドナビは admin 専用レイアウト
   （`_admin`）にしかなく、member はトップページ 1 枚しか見えない。全認証ユーザー共通の
   レイアウトに統合する。
3. **admin と member の機能差はサイドメニューの項目の有無で表す。** role ごとに別画面を作るのでは
   なく、同じメニューを permission で絞る。

## 2. 現状（実装者向けの最小コンテキスト）

### 2.1 バックエンド（変更しない側）

`apps/backend/src/authorization.ts` の RBAC は**既に member へ `file:read` を与えている**:

```ts
member: ['task:read', 'file:read'],
admin:  ['task:read', 'task:write', 'file:read', 'file:write'],
```

files の read 系 3 エンドポイント（一覧・検索・content URL 発行）は `auth({ action: 'file:read' })`、
write 系 4 エンドポイント（作成・確定・PUT・DELETE）は `auth({ action: 'file:write' })` で保護済み。
つまり **member はサーバ的には今日でもファイルを読める**が、フロントの画面に到達できない。

`GET /api/me` は `permissions`（role 由来の action 配列）と `rootFileNodeId` を返す。フロントの
permission 判定はこのレスポンスだけを見る（`entities/session` の `hasPermission`）。

### 2.2 フロントエンド（変更する側）

| いま                                                                 | 内容                                                                                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `app/routes/index.tsx` → `pages/home`                                | トップ（`/`）。サイドナビ無し。`AppHeader variant="top"` + 読み取り専用タスク一覧                  |
| `app/routes/_admin.tsx`                                              | pathless レイアウト。`AdminGuard` + `SidebarProvider` + `AppSidebar` + `AppHeader variant="admin"` |
| `_admin.tasks.*` / `_admin.users.tsx` / `_admin.files.tsx`(+`.lazy`) | 管理画面群。member は `AdminGuard` で `/` へ送り返される                                           |
| `widgets/app-sidebar`                                                | `navItems` は静的 3 件（タスク / ファイル / ユーザー）。permission を見ていない                    |
| `widgets/app-header`                                                 | `variant: 'top' \| 'admin'` で SidebarTrigger の有無・タイトル・ドロップダウン内導線を分岐         |
| `widgets/file-manager`                                               | SVAR `Filemanager`（v2.6.0）のラップ。`readonly` prop は未使用                                     |

`AdminGuard` / `useIsAdmin`（`features/auth`）の admin 判定は `hasPermission(session, 'task:write')` が
単一定義。

SVAR `Filemanager` は `readonly?: boolean` と `menuOptions?: (mode, item) => IFileMenuOption[] | false`
を props に持つ（`node_modules/@svar-ui/react-filemanager/types/index.d.ts`）。

## 3. 設計判断

### 3.1 member は read-only。backend は触らない

member に許すのは `file:read` の範囲（閲覧・検索・ダウンロード・プレビュー）だけ。アップロードを
含む書き込みを member に開けるかは 0001 §13-1 から持ち越しの論点だが、**この計画では開けない**
（開けるなら `authorization.ts` の 1 行変更で済み、UI は本計画の permission 分岐がそのまま効く）。

したがって backend の変更はゼロ。member の write 系 403 は既存のルートテストが担保している。

### 3.2 レイアウトは「共通シェル + 内側の AdminGuard」の二段

pathless レイアウトを二段に分ける:

- **`_app`（新規）** — 全認証ユーザー共通のシェル。`SidebarProvider` + `AppSidebar` + `AppHeader`。
  role ゲートは持たない（認証自体はルートルートの `AuthGuard` が担当済み）。
- **`_app._admin`（新規）** — `AdminGuard` だけを持つ内側の pathless レイアウト。tasks / users を
  抱える。見た目は持たない（シェルは外側の `_app` のもの）。

`/files` は `_app` 直下（ゲート無し）に移す。`/`（ホーム）も `_app` 配下に入れ、**全画面が同じ
サイドナビ付きシェル**になる。0001 §9.1 の「一貫性のため `/files` も `_admin` 配下」という判断は、
「画面到達性も RBAC（permission）に揃える」という本計画の方針で置き換える。

### 3.3 メニューは permission 宣言で絞る

各項目が「表示に要る条件」を宣言し、session の permissions で filter する。項目と条件:

| 項目       | to       | 表示条件                 | member | admin |
| ---------- | -------- | ------------------------ | ------ | ----- |
| タスク     | `/`      | なし（認証済みなら常時） | ✔      | ✔     |
| タスク管理 | `/tasks` | admin（`useIsAdmin`）    | —      | ✔     |
| ファイル   | `/files` | `file:read`              | ✔      | ✔     |
| ユーザー   | `/users` | admin（`useIsAdmin`）    | —      | ✔     |

- 「タスク」は従来のトップ（読み取り専用一覧）。member にとっての実質ホーム。
- **admin 専用項目の判定は `useIsAdmin` を再利用する**（admin 判定の単一定義を `features/auth` に
  保つ。`widgets → features` は FSD の下向き import で合法）。`user:*` のような action は
  backend に存在しないので、ここで独自の permission を発明しない。
- 「ファイル」だけは role ではなく素の permission（`file:read`）で判定する。将来 member から
  `file:read` を外す運用変更が UI に自動で追随するようにするため。
- session ロード中（`undefined`）は条件付き項目をすべて非表示に倒す（`hasPermission` /
  `useIsAdmin` の既存挙動どおり。ちらつき防止のためのスケルトンは作らない）。

### 3.4 file-manager は `readonly` prop で書き込み UI を落とす

`FileManagerWidget` は既に `sessionQuery` を読んでいる。`hasPermission(session, 'file:write')` が
偽なら `<Filemanager readonly ... />` で描画する。

- これは **UX であって security boundary ではない**（`apps/backend/CLAUDE.md` の原則どおり、門番は
  サーバ RBAC の 403）。RPC を直接叩いた member の write が 403 になることは backend の既存テストが
  保証している。
- `readonly` が期待どおりでも、**ダウンロード・プレビュー・検索という read 系操作が残ること**を
  member ユーザーで実機確認する（§5 Phase 4）。SVAR の `readonly` が read 系まで消す、または
  write 系を消し残す場合は、`menuOptions` で項目単位に補正する（フォールバック。§7-1）。
- intercept 配線（`model/handlers.ts`）は readonly でも張ったままにする（write 系アクションは
  widget 側から発火しなくなるだけ）。handlers に permission 分岐を持ち込まない。

### 3.5 AppHeader の variant を廃止する

サイドナビが全画面に付くと `variant: 'top' | 'admin'` の分岐（SidebarTrigger の有無・
「管理画面へ」「トップへ」のドロップダウン導線）は不要になる。ヘッダーは 1 種類にする:

- SidebarTrigger 常時表示 + 固定タイトル + ユーザーメニュー（email / ログアウト）。
- 画面間の遷移導線はすべてサイドメニューに一本化する（ドロップダウンの遷移項目は削除）。

## 4. ルートファイルの改廃

| Before                        | After                              | 備考                                        |
| ----------------------------- | ---------------------------------- | ------------------------------------------- |
| `index.tsx`                   | `_app.index.tsx`                   | HomePage。自前ヘッダーはシェルに移す        |
| `_admin.tsx`                  | `_app.tsx` + `_app._admin.tsx`     | シェルとゲートを分離                        |
| `_admin.files.tsx`(+`.lazy`)  | `_app.files.tsx`(+`.lazy`)         | AdminGuard の外へ。遅延ロードは維持         |
| `_admin.tasks.index.tsx` 等 4 | `_app._admin.tasks.index.tsx` 等 4 | パスは従来どおり `/tasks`・`/tasks/$taskId` |
| `_admin.users.tsx`            | `_app._admin.users.tsx`            |                                             |

URL は一切変わらない（pathless レイアウトのみの再編）。`routeTree.gen.ts` は `pnpm dev` /
`pnpm build` で再生成する（手で触らない）。

## 5. 実装ステップ

### Phase 1 — レイアウト再編（app 層）

1. `_app.tsx` を新設: `SidebarProvider` + `AppSidebar` + `SidebarInset`（`AppHeader` + `Outlet`）。
2. `_app._admin.tsx` を新設: `AdminGuard` + `Outlet` のみ。
3. §4 の表どおりにルートファイルを rename。`pages/home` から自前の `AppHeader` を外し、
   コンテンツだけにする（「サイドナビ無しのトップ」という前提コメントも直す）。
4. `routeTree.gen.ts` を再生成し、全 URL（`/`・`/tasks`・`/tasks/new`・`/tasks/$taskId`・
   `/tasks/$taskId/edit`・`/users`・`/files`）が従来どおりであることを確認。

### Phase 2 — AppSidebar の permission 分岐

`navItems` に表示条件を持たせ、`useIsAdmin()` と `hasPermission(session, 'file:read')` で絞る
（§3.3 の表）。`isActive` は現状の `pathname === item.to` 一致のままでよい（`/` と `/tasks` が
別項目として併存するため前方一致にしない）。

### Phase 3 — AppHeader の統一

`variant` prop を削除し §3.5 の 1 形態にする。呼び出し側（`_app.tsx` のみになる）も追随。

### Phase 4 — file-manager の readonly

1. `FileManagerWidget` で `hasPermission(session, 'file:write')` を判定し `readonly` を渡す。
2. member（oidc-server-mock の `member`/`member`）でログインして実機確認:
   - 一覧・フォルダ展開・検索・ダウンロード・画像プレビューが**できる**こと。
   - 新規フォルダ・アップロード・リネーム・移動・削除の UI（ツールバー・コンテキストメニュー・
     DnD）が**出ない/効かない**こと。
3. `readonly` で不足があれば `menuOptions` で項目単位に補正する（§7-1）。

### Phase 5 — テスト

`renderAt`（実ルートツリーをインメモリ履歴で描画するヘルパ）を使い、session モックの
`permissions` を member / admin で出し分けて検証する:

- **ルーティング**: member（`['task:read','file:read']`）で `/files` が描画される・`/tasks` と
  `/users` は `/` へ戻される。admin で従来どおり全ルート到達可。
- **サイドバー**: member はメニューが「タスク」「ファイル」の 2 件、admin は 4 件。
- **file-manager**: `file:write` の有無で `readonly` が切り替わる（widget のラッパ単体で検証。
  SVAR 本体の readonly 挙動そのものは実機確認の担当。Phase 4）。
- 既存テストの追随: `variant` を渡している箇所・`_admin` の route id に依存する箇所を直す。

### Phase 6 — ドキュメント

- [`apps/frontend/CLAUDE.md`](../../apps/frontend/CLAUDE.md): flat routes の表とレイアウト説明を
  実態（`_app` / `_app._admin`）に合わせて更新する。**現状の表は既に実装とズレている**
  （`_admin` が載っておらず「`/` は `/tasks` へ redirect」と書かれている）ので、本計画の完了形で
  書き直す。
- [`docs/specs/file-storage.md`](../specs/file-storage.md): 認可の節が無ければ「member は
  `file:read`（read-only UI）、write は admin のみ。UI の readonly は UX で門番はサーバ」を 1 段落
  追記する。

### 通すもの

`pnpm lint` / `pnpm format:check` / `pnpm typecheck` / `pnpm test` / `pnpm steiger`（ルートから）。

## 6. 受け入れ条件

- [x] member でログインすると全画面にサイドメニューが出て、項目は「タスク」「ファイル」のみ
      （`app/router.test.tsx`）。
- [x] member が `/files` でツリーを閲覧・検索・ダウンロード・アップロードできる
      （`file:write` を付与したため。backend は `files.post` / `files.$fileId.delete` のテストで確認）。
- [x] `file:write` を持たないユーザーには read-only の widget が出て、メニューからも DnD からも
      書き込みが発火しない（`widgets/file-manager/ui/file-manager.test.tsx`）。`readonly` が
      閲覧・検索・ダウンロード・プレビューを残すことは SVAR 2.6.0 の実装で確認（§7-1）。
- [x] member が `/tasks`・`/users` を直打ちすると `/` へ戻される（`app/router.test.tsx`）。
- [x] admin は従来の全機能に到達でき、メニューは 4 件（タスク / タスク管理 / ファイル / ユーザー）。
- [x] URL 構成が変わっていない（`routeTree.gen.ts` の `FileRoutesByFullPath` で確認）。
- [x] db / iac に差分が無い。backend の差分は `authorization.ts` の 1 行とその追随テストだけ。
- [x] `pnpm lint` / `pnpm format:check` / `pnpm typecheck` / `pnpm test` / `pnpm steiger` が緑。
- [x] Phase 6 のドキュメント更新が済んでいる。
- [ ] **ブラウザでの実機確認は未実施**（member / admin でログインして `/files` の見た目と
      ドラッグ＆ドロップの挙動を目視する）。

## 7. 未決事項（実装中に判断する）

1. **SVAR `readonly` の正確な範囲** → 解決（v2.6.0 の実装を読んで確認）。`readonly` が落とすのは
   サイドバーの「Add New」ボタンと、コンテキストメニューを `Preview` + `download` だけに絞ること。
   検索ボックス・ビュー切り替え・プレビュー・ダウンロード・ダブルクリックでの open は**残る**ので
   `menuOptions` での補正は要らない。一方で**ドラッグ＆ドロップのアップロード領域は残る**ため、
   書き込みアクションの intercept をキャンセルに差し替えた（冒頭「実装時の計画からの変更」）。
2. **「タスク」（`/`）と「タスク管理」（`/tasks`）の併存。** admin から見ると読み取り専用の `/` は
   冗長。`/tasks` を permission で出し分けて 1 画面に統合する案はあるが、本計画では画面の中身を
   変えない（メニュー形式で機能差を表す、が要件）。統合するなら別計画。
3. **member にアップロードを開けるか**（0001 §13-1 持ち越し）→ **開けた**。`authorization.ts` の
   member に `file:write` を足し、UI は本計画の permission 分岐がそのまま追随した
   （冒頭「実装時の計画からの変更（その 2）」）。

## 8. 参照

- [`apps/frontend/CLAUDE.md`](../../apps/frontend/CLAUDE.md) — FSD レイヤ・flat routes 規約・
  SVAR ウィジェットの表示状態の規約。
- [`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md) — 認証・認可（`auth({ action })` と
  `authorization.ts` の単一定義源）。
- [`docs/specs/file-storage.md`](../specs/file-storage.md) — ファイル管理の仕様。
- [ADR 0001](../adr/0001-svar-file-manager.md) — SVAR File Manager 採用と `/files` 遅延ロード。
