---
name: fix-pnpm-audit
description: このモノレポ（project-template-2026）の `vp pm audit` で出た依存の脆弱性を、エージェントが方針を決めて解消し、PR まで作る。最初に不要になった `minimumReleaseAgeExclude` と、目印付きの `overrides` を掃除し、そのあと脆弱性を 1 件ずつ「直接依存の更新 → 宣言範囲内での推移依存の更新 → overrides / exclude → 待つ・見送る」の順で判断して直す。検証（cold cache・vp check・テスト・build・E2E）を通し、手動テストの項目を添えた PR を作り、CI を見届ける。ユーザーが `/fix-pnpm-audit` と打ったときだけ使う。
disable-model-invocation: true
---

# 依存の脆弱性を解消して PR を作る

方針はすべてエージェントが決める。人は PR で判断を確かめるので、**取った方針と理由、取らなかった方針と
その理由を、PR から辿れるように残す**ことが一番大事な成果物になる。

依存の扱いの前提（Takumi Guard プロキシ・`minimumReleaseAge`・cold cache での検証・`tarball:` の扱い・
exclude を足す基準）は README の「依存の追加・更新」節に、検証から PR・CI の見届けまでの手順は
[`open-pr` skill](../open-pr/SKILL.md) にある。**最初に両方を必ず読む**。ここには書き写さない。

pnpm は直接呼ばず、`vp` を通す（`vp pm audit`・`vp why`・`vp info` など）。pnpm は個別のインストールを前提に
しておらず、あっても `packageManager` で指定した版とずれることがある。

## 全体の流れ

1. 準備: ブランチを切り、現状を把握する
2. 掃除: 不要になった exclude と overrides を削除する
3. 脆弱性ループ: 1 件ずつ判断して直し、audit をやり直す
4. 検証
5. 手動テストの項目を導く
6. PR を作り、CI を見届ける

コミットは**掃除 1 件・脆弱性 1 件ごとに 1 つ**に分ける。PR は 1 本にまとめる。差し戻したい判断があれば、
人がそのコミットだけを revert できるようにするためである。

## 1. 準備

- 作業ツリーがクリーンで、`main` が `origin/main` と一致していることを確かめる。`gh auth status` も確かめる。
  どれかが満たせなければ、そこで止めてユーザーに伝える。
- `chore/audit-YYYYMMDD` ブランチを切る。
- `vp install` を通す（新しい clone や worktree には node_modules がなく、`vp pm audit` / `vp why` が正しく
  動かない）。
- 今の時刻（`date -u`）を出す。
- `vp pm audit --json` を取り（脆弱性があると終了コードは 1 になる）、advisory ごとに「パッケージ・深刻度・脆弱な範囲・修正版・経路」を一覧にする。
  実行前の件数は `metadata.vulnerabilities` から取り、PR の「変更点」に使う。
- `pnpm-workspace.yaml` の `minimumReleaseAgeExclude` と `overrides` を一覧にする。

### 21 日の判定

公開日時は `vp info <pkg> time --json` で取る。`minimumReleaseAge` は分単位で効くので、日付だけで比べず
**公開日時 + 21 日 < 今の時刻** で判定する（日付だけだと境目の当日を誤る）。コメントや PR に期日を書くときは、
UTC の公開日時 + 21 日を**翌日に切り上げた日付**にする（例: 2026-12-12 13:21Z 公開 → 「2027-01-03 以降」）。

候補にする版は正式リリースだけにする。`1.0.0-rc.6` のような pre-release や、dist-tag だけで配られている版は
対象外（`latest` タグより新しい正式版がなければ、`latest` が最新とみなす）。

## 2. 掃除

先に掃除するのは、そのあとの audit の結果を実態どおりにし、不要な緩和の上に新しい判断を重ねないためである。

### minimumReleaseAgeExclude

`# [audit]` の目印の有無にかかわらず全エントリが対象（README の方針で、exclude はすべて一時的な措置）。
**期日のコメントではなく、registry の公開日時で判定する**。コメントは人が書くのでずれることがある。

- 除外した版が 21 日を満たしていれば（上の「21 日の判定」）削除する
- その版がもう lockfile にない場合も削除する
- 親と一緒に足した依存のエントリ（コメントで分かる）は、親と一緒に削除する

削除したら `vp install` を通す。まだ必要なエントリを消していれば、pnpm が `minimumReleaseAge` 違反で失敗
するので、そのエントリは戻す。

### overrides

**`# [audit]` の目印があるエントリだけ**が対象。目印のないエントリ（例: `vite@*: 'catalog:'`）は脆弱性とは
関係のない意図した設定なので、触らない。

1 エントリずつ外して `vp install` し、`vp pm audit` をやり直す。

- 外しても対応していた advisory が出てこない → 削除を確定する（親が修正版を要求するようになった、親が依存を
  外した、など）
- 出てくる → 元に戻し、「まだ必要」として PR に理由を書く

install が `minimumReleaseAge` 違反で失敗した場合、それは exclude の問題であって、その override が必要か
どうかとは別の話である。混同しない。

## 3. 脆弱性ループ

advisory を 1 件ずつ処理する。まず `vp why -r <pkg>` で経路を調べ、その依存が**本番のランタイム**・
**dev 用の CLI やツール**・**ビルド時**のどれで使われるかを判定する（あとで影響の判断と手動テストに使う）。

### 到達するかの調べ方

exclude を足すか、待つ・見送るかは、脆弱なコードに到達するかで決まる。推測で決めず、次で確かめる。

1. advisory の本文（`vp pm audit --json` の `url` 先）から、脆弱な API・モジュール・条件を特定する
   （例: esbuild の `serve`、hono の `hono/aws-lambda` アダプタ + ALB）
2. 利用側のコード（`apps/` `packages/`）を grep し、その API・モジュールを使っているかを見る
3. 推移依存なら、親の依存の実装（`node_modules/.pnpm/<親>@<版>/node_modules/<親>/dist`）を grep する
4. 前提となる構成（ALB の有無、Windows で動くか等）は `apps/iac` やデプロイ先から確かめる

調べた grep と結果は、PR の理由欄に要点を書く。

次の順に、上から当てはまる方法で直す。上の方法ほど、依存を緩めずに済み、変更が小さい。

1. **直接依存を patch / minor で上げて直る**: その直接依存の新しい版が、修正版を要求する（または修正版で
   解決される）かを `vp info <直接依存>@<版> dependencies` で確かめる。
2. **直接依存を major で上げて直り、コード修正が要らない**: 上げる。`vp check` とテストが通れば、コード修正は
   要らないとみなす。
3. **宣言範囲内で推移依存を上げて直る**: `vp update -r <pkg> -- --depth Infinity`。
4. **範囲を破れば直る**: 親を指定した `overrides`（`'<親>><pkg>': '<範囲>'`）を、目印付きで足す。
5. **修正版が 21 日を満たさず、README の基準をすべて満たす**: `minimumReleaseAgeExclude` に足す。
6. **上のどれにも当たらない**: 待つか、見送る。
7. **直接依存の major 更新で直るが、コード修正が要る**: 手を付けず、PR に「要判断」として載せる。API の破壊的
   変更への追従は、依存の更新とは別の規模の作業になるためである。

各手順の注意点を以下に書く。

### 直接依存を上げるとき（1・2）

その直接依存を宣言している**すべてのワークスペース**で揃えて上げる（例: hono は backend・backend-auth・
frontend・iac が宣言している）。`vp add <pkg>@^<版> --filter <ワークスペース名>` を使う。devDependencies の
ものは `-D` を付ける（付けないと dependencies に移ってしまう）。上げる版も 21 日の境目より前に公開された
ものにする。

次の依存は、`package.json` と lockfile だけを上げると壊れる。推移依存の更新（3）で一緒に動いた場合も同じなので、
lockfile の差分で確かめ、揃えるものを同じコミットで変える。

- **Playwright**（`@playwright/test`・`playwright`・`playwright-core`）: `docker-compose.yml` の `playwright`
  サービスの、イメージのタグとマウント元のパス（`playwright-core@<版>`）を、lockfile の版に揃える。揃えないと
  マウント元が無くなり、E2E のブラウザが起動しない。取り込んだ skill（`playwright-cli`・`playwright-trace`）も
  [`apps/e2e/CLAUDE.md`](../../../apps/e2e/CLAUDE.md) の写し元から写し直す（`LICENSE` と `NOTICE` は写し元に
  無いので、消さずに残す）。
- **`catalog:` で参照している依存**（`vite-plus`・`vite`）: `vp add` を使わず、`pnpm-workspace.yaml` の `catalog` の
  版を書き換えて `vp install` する。`vp add` だと、`package.json` の `catalog:` が版の直書きに変わりうる。`vite` は
  `vite-plus` と組になる版にする（`vp info vite-plus@<版> dependencies` の `vite` に出る）。21 日の判定は両方に
  かける。上げたあと、各 `package.json` の参照が `catalog:` のままであることを確かめる。

直接依存の最新版でも、修正版を必須にしていない（推移依存の範囲が脆弱な版を含んだまま）ことは多い。その場合
は直接依存を上げても確実には直らないので、3 に進む。

### 宣言範囲内で上げるとき（3）

pnpm は推移依存を特定の版に指定する更新を受け付けず、範囲内で 21 日を満たす最新版を選ぶ。最小の修正版を
狙うには overrides が要るが、overrides を増やさないことを優先して、選ばれた版を受け入れる。**minor 以上を
またいだ場合や、依存構成が変わった場合は、PR に書く**。

### overrides を足すとき（4）

範囲を破るので、親のパッケージの動作は保証されない。足す前に、親を上げて解消できないかをもう一度確かめる。
すでに同じパッケージを対象にした目印付きのエントリがあれば、新しく足さずに更新する。書式は次のとおり。

```yaml
overrides:
  # [audit] https://github.com/advisories/GHSA-xxxx-xxxx-xxxx
  # 外す条件: <親> が <pkg> の修正版を要求するようになったら
  '<親>><pkg>': '^<修正版>'
```

### exclude を足すとき（5）

README の基準（本番で到達・外から突ける・high 以上）を 1 つでも満たさなければ、足さずに 6 に回す。足す
ときの書式は次のとおり。

```yaml
minimumReleaseAgeExclude:
  # [audit] https://github.com/advisories/GHSA-xxxx-xxxx-xxxx
  # <版> は YYYY-MM-DD 公開。YYYY-MM-DD 以降は不要。
  - '<pkg>@<版>'
  # <pkg>@<版> の依存。<pkg> と同時に不要になる。
  - '<依存>@<版>'
```

公開者が以前の版と同じメンテナか、changelog と差分の大きさが修正内容に見合っているかを確かめ、結果を PR に
書く。

### 待つ・見送るとき（6）

- **待つ**: 修正版はあるが 21 日を満たさない。満たす日付を書く。到達しないことも分かっていれば、理由に
  併記する（分類は「待つ」にする。期日があれば次の行動が決まるため）。
- **見送る**: 今の依存構成では修正版に上げる手段がない（親が古い版に固定している、等）。到達しない理由を
  具体的に書く（例: 「advisory は esbuild の `serve` に関するもので、esbuild-kit は `transform` しか使わない。
  drizzle-kit は devDependency」）。何が変われば対応できるか（例: 「drizzle-kit が `@esbuild-kit` を外したら」）
  も書く。

lockfile は固定されているので、期日を過ぎても自動では上がらない。期日を過ぎたあとに `/fix-pnpm-audit` を
再実行すれば、手順 1〜3 の方法で拾える。PR（または終了時の報告）に「次に実行する目安の日付」を書く。

audit の件数を 0 にすること自体は目的ではない。到達しない脆弱性のために overrides や exclude を足すと、
防御を緩めるだけで得るものがない。

### 1 件ごとの締め

- `vp install` を通し、`vp pm audit` で対象の advisory が消えたことを確かめてからコミットする。
- **audit をやり直し、新しく出たものを対象に加える**。1 件直すと、同じパッケージの別の範囲を対象にした
  advisory が見えるようになることがある。
- コミットメッセージは「chore: `<pkg>` を〜して脆弱性を解消する」の形にし、本文に advisory の ID・経路・
  その方法を選んだ理由（上の方法で直らなかった理由も）を書く。

## 変更が 1 件もなかったとき

掃除でも脆弱性ループでもコミットが 1 つもなければ、手順 4〜6 は行わない（PR は差分がないと作れず、検証する
ものもない）。作ったブランチを消し、`main` に戻る。代わりに、PR 本文の「掃除」と「対応しなかった脆弱性」に
当たる内容と、次に実行する目安の日付（「待つ」の期日のうち一番早いもの）をユーザーに報告して終える。

## 4. 検証

すべてのコミットが終わったら、次を通す。

- README の手順での cold cache インストール。マニフェストは scratchpad の新しいディレクトリに次でコピーする:
  `git ls-files 'package.json' '*/package.json' pnpm-lock.yaml pnpm-workspace.yaml .npmrc | xargs -I{} rsync -R {} <dir>/`
- lockfile に `tarball: https://registry.npmjs.org/` が直書きされていないこと
- `vp check`・`vp run test`・`vp run steiger`・`vp run build`
- `vp run e2e`。依存の変更では CI も E2E を走らせるので、手元で先に確かめる。前提は `vp run local:env`（`.env` が
  無ければ作る）→ `vp run local:up`

落ちたら原因を直す。E2E とスクリーンショットの差分の扱いは `open-pr` skill の「検証」に従い、通すために基準画像を
撮り直さない。pre-commit フックもバイパスしない。直せない場合は、その変更のコミットを外し、PR に
理由を書いて「要判断」に回す。

## 5. 手動テストの項目を導く

自動テストが通らない経路だけを、具体的な操作として挙げる。「動作確認してください」のような定型文は、
レビューする人に何も伝えないので書かない。

上げた依存ごとに、手順 3 で判定した使われ方から導く。

- **本番のランタイム**: その依存を通る画面・API を挙げる（例: hono → ローカルでログインし、主要な API を
  叩く）
- **dev 用の CLI やツール**: そのコマンドを挙げる（例: shadcn 経由 → `vp dlx shadcn add <component>`。
  drizzle-kit 経由 → `vp run db:generate`）
- **ビルド時**: ビルドやデプロイ合成を挙げる（例: `vp run cdk:synth`）
- **範囲を破った overrides**: 親のパッケージが動くかを、重点的に確かめる項目にする

挙げるものがなければ「なし」と理由を書く。ローカルで確かめられない条件（Windows でしか起きない、など）は、
「この PR では確認できない」と明記する。

## 6. PR を作り、CI を見届ける

`open-pr` skill の「PR を作る」から「結末を見届ける」までに従う。この skill で決めるのは次だけ。

- 本文は [`pr-template.md`](pr-template.md) を使う。リポジトリの PR テンプレートの見出しに、掃除や脆弱性の節を
  足したもの。リポジトリのテンプレートに、ひな形に無い見出しが増えていたら、それも足す。
- タイトルは「chore: 依存の脆弱性を解消する（YYYY-MM-DD）」とする。
- ユーザーへの報告に、要判断の項目があればその要約と、次に実行する目安の日付を加える。
