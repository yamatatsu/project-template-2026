import { defineConfig } from 'vite-plus';

// lint / fmt / staged はワークスペースルートのこのファイルだけが読まれる（パッケージ側の
// vite.config.ts に書いても `vp check` は無視する）。パッケージ固有の差分は overrides で表す。
export default defineConfig({
  fmt: {
    printWidth: 100,
    tabWidth: 2,
    useTabs: false,
    semi: true,
    singleQuote: true,
    trailingComma: 'all',
    insertFinalNewline: true,
    sortImports: true,
    sortTailwindcss: true,
    ignorePatterns: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.claude/skills/**',
      '**/routeTree.gen.ts',
      '**/src/migration/ddl/**',
    ],
  },
  lint: {
    plugins: ['typescript', 'react', 'react-hooks', 'import', 'vitest'],
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    categories: {
      correctness: 'error',
      suspicious: 'warn',
      perf: 'warn',
    },
    env: {
      browser: true,
      es2024: true,
    },
    // typeCheck で型チェック（tsgolint）も lint に載せ、各パッケージの tsconfig.json で検査する。
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      'react/react-in-jsx-scope': 'off',
      'import/no-unassigned-import': 'off',
      'typescript/no-explicit-any': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
      'typescript/ban-ts-comment': 'error',
      'typescript/no-empty-object-type': 'error',
      'typescript/no-unsafe-declaration-merging': 'error',
      'typescript/no-unnecessary-type-constraint': 'error',
      'typescript/prefer-as-const': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
      // React Compiler を導入していないため、Compiler が最適化を諦めるという警告は意味を持たない。
      'react/incompatible-library': 'off',
      // 戻り値の欠落は TypeScript（明示した戻り値型と switch の網羅性）が検査する。Hono の middleware は
      // 「Response を返して打ち切る／next() して何も返さない」が I/F なので、このルールとは両立しない。
      'typescript/consistent-return': 'off',
      // テストを止めて CI を通すことを機械的に防ぐ。外すには lint の抑止コメントが要り、PR の差分に残る。
      'vitest/no-disabled-tests': 'error',
      'vitest/no-focused-tests': 'error',
      // vitest プラグインは上の 2 つのために入れている。mock の型引数を必須にするかは別に決める。
      'vitest/require-mock-type-parameters': 'off',
    },
    ignorePatterns: [
      'dist',
      'node_modules',
      '*.config.*',
      '**/routeTree.gen.ts',
      'apps/iac/cdk.out',
      'apps/iac/cloudfront',
    ],
    overrides: [
      {
        files: ['**/*.test.ts', '**/*.test.tsx', '**/__tests__/**'],
        rules: {
          'no-console': 'off',
          // レスポンス JSON の形を決め打ちしたり、negative test で型契約をわざと外したりするため。
          'typescript/no-unsafe-type-assertion': 'off',
        },
      },
      {
        files: ['apps/e2e/**/*.ts'],
        rules: {
          // vitest プラグインの no-disabled-tests は @playwright/test の test を見ないので、ここで止める。
          // test.describe.skip も拾うため、オブジェクトを絞らずプロパティ名だけで禁じる。
          'no-restricted-properties': [
            'error',
            { property: 'skip', message: 'テストを止めて通さず、原因を直す。' },
            { property: 'fixme', message: 'テストを止めて通さず、原因を直す。' },
            { property: 'fail', message: '落ちることを期待値にせず、原因を直す。' },
            { property: 'only', message: '一部のテストだけを走らせたままコミットしない。' },
          ],
        },
      },
      {
        files: ['apps/iac/**/*.ts'],
        rules: {
          'no-new': 'off',
        },
      },
    ],
  },
  staged: {
    '*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}': 'vp check --fix --no-error-on-unmatched-pattern',
    '*.{json,jsonc,css,md}': 'vp fmt --no-error-on-unmatched-pattern',
  },
});
