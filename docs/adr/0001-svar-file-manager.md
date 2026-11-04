# ADR 0001 — ファイル管理 UI に SVAR File Manager を使い、`RestDataProvider` は使わない

- ステータス: **採用**（2026-08-01）

## 背景

ファイル管理機能の UI として、ツリー・一覧・コンテキストメニュー・ドラッグ移動・アップロード領域を
自前で組むのは大きい。[SVAR React File Manager](https://svar.dev/react/filemanager/) はこれを一式提供する。

同 package は `@svar-ui/filemanager-data-provider` の `RestDataProvider` を同梱しており、`api.setNext(provider)`
と 1 行書けば全データ操作が REST 呼び出しに変換される。

## 決定

**`@svar-ui/react-filemanager` を採用する。ただし `RestDataProvider` は使わず、`api.intercept()` で全データ
アクションを自前配線し、Hono RPC クライアント（`AppType`）へ繋ぐ。**

## 理由

採用側:

- **MIT ライセンス**。商用利用に制約が無い。
- ツリー・カード/テーブル/2 ペイン表示・コンテキストメニュー・ホットキー・アップロード drop 領域・
  プレビューペインが揃っており、自前実装との差が大きい。
- TypeScript の型定義が付属し、アクションが `api.exec` / `api.on` / `api.intercept` の 1 系統に集約されている
  ので、配線の差し替え口が明確。

`RestDataProvider` を使わない側:

1. **アップロードのオフロードと噛み合わない。** provider は `create-file` のファイルを **multipart で自前
   バックエンドへ送る**前提で作られている。[ADR 0002](0002-presigned-direct-s3-transfer.md) の
   「バイトは API を通さない」と根本的に相容れない。
2. **契約が公式に文書化されていない。** ドキュメントはエンドポイント仕様を示さず Go 実装の参照リポジトリを
   指すだけ。サーバ側の契約を第三者の実装から読み取って合わせにいくことになる。
3. **リポの原則に反する。** このリポはフロント ⇄ バックの契約面を `AppType` 一本に集約している
   （[`docs/specs/backend-architecture.md`](../specs/backend-architecture.md) §6）。provider を使うと
   **型のない第 2 の契約面**が生まれ、どちらが正か分からなくなる。

自前配線のコストは intercept ハンドラ 1 ファイル程度で、上記 3 点に見合わない。

## 検討した代案

- **ファイル管理 UI を自前で作る（不採用）** —— ツリー・複数選択・ホットキー・ドラッグ移動の実装量が
  この計画の他の全部より大きい。
- **`RestDataProvider` に合わせてサーバを作る（不採用）** —— 契約が未文書化なうえ、アップロードが
  API 経由に固定される。ADR 0002 を捨てることになる。

## 結果

widget の作りが設計を縛る。以下は**制約として受け入れる**（詳細は
[`docs/plans/0001-file-manager-s3.md`](../plans/0001-file-manager-s3.md) §2）:

- `data` の `id` が**パス文字列**であること → [ADR 0007](0007-file-tree-parent-id.md)。
- widget が**楽観ロックの版を知らない** → 一覧レスポンスの `version` を `IEntity` の追加プロパティとして
  運び、intercept 内で `api.getFile(id)` から読んで `expectedVersion` に詰める。
- 既定アイコンが**外部 CDN**（`cdn.svar.dev`）を引く → `icons="simple"` にして実行時の第三者依存を作らない。
- 検索が**クライアント側フィルタ** → 遅延読み込みと併用すると壊れるので `intercept('filter-files')` で
  サーバサイド検索に差し替える。
- widget が自前のデータストアを持つ → **ツリーの表示状態は widget のストアだけが持つ**ことにし、
  TanStack Query と二重管理しない。

## 見直す条件

widget のメジャーバージョンアップでアクションの契約が変わったとき、intercept 配線が壊れる。
`@svar-ui/*` の更新時は `/files` の一連の操作を必ず手で通すこと。
