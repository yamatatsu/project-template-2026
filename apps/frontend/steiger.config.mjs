import fsd from '@feature-sliced/steiger-plugin';
import { defineConfig } from 'steiger';

export default defineConfig([
  ...fsd.configs.recommended,
  // shared はセグメント単位で import するため public-api ルールを緩和する。
  {
    files: ['./src/shared/**'],
    rules: {
      'fsd/public-api': 'off',
    },
  },
  // delete-task の参照元は pages/tasks（詳細）だけだが、確認ダイアログと削除の API 呼び出しまでを含む
  // ユーザー操作なので、task-form と同じく features に置いている。意図した構成として緩和する。
  {
    files: ['./src/features/delete-task/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  // SVAR File Manager は全アクションが単一の api オブジェクトに集まる構造で、intercept 配線を
  // features に割ると api の参照が各所へ散る。widgets/file-manager/model/ に配線を集約し、
  // 実際のミューテーションだけを features/* に切り出しているため、参照元は widgets/file-manager
  // だけになる（docs/plans/0001-file-manager-s3.md §9.1）。widgets → features の依存方向は
  // 正しいので、意図した構成として insignificant-slice を緩和する。
  {
    files: [
      './src/entities/file-node/**',
      './src/features/upload-file/**',
      './src/features/download-file/**',
      './src/features/manage-file-node/**',
      './src/widgets/file-manager/**',
    ],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  // FSD v2.1 は app レイヤの `providers` を目的を表すセグメントとして認めている（React の
  // Provider 群を束ねる場所）。segments-by-purpose は名前だけで「中身の種類」と誤判定するので緩和する。
  {
    files: ['./src/app/**'],
    rules: {
      'fsd/segments-by-purpose': 'off',
    },
  },
  // テスト・設定ファイル・生成物はアーキテクチャ解析の対象外。
  // テストコードの置き場は __tests__ ディレクトリ（または同居の *.test.{ts,tsx}）に統一する。
  // `test` ディレクトリは意図的に免除しない（FSD 解析に晒すことで __tests__ へ誘導する）。
  // routeTree.gen.ts は tanstackRouter が app/ に生成するルートツリー（手で触らない）。
  {
    ignores: ['**/*.test.{ts,tsx}', '**/__tests__/**', '**/*.config.*', '**/routeTree.gen.ts'],
  },
]);
