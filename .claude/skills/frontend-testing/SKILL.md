---
name: frontend-testing
description: このモノレポ（project-template-2026）の `apps/frontend`（React SPA）で、Vitest + React Testing Library のテストを書く／直す／レビューするときのガイド。API（Hono RPC の `client`）の mock、ルート単位の描画（`renderAt`）と部品単位の描画（QueryClientProvider で包む）の使い分け、fixtures（`makeTask` / `rpcResponse`）、要素の引き方、何をこの層で確かめ何を E2E に任せるかをまとめる。以下のいずれかのとき必ず読むこと —— (1) `apps/frontend` に画面・feature・widget を足す／直す、(2) `*.test.tsx` を書く・直す、(3) `vi.mock('@/shared/api')`・`renderAt`・`rpcResponse`・`makeTask`・`userEvent` の使い方を知りたい。
---

# apps/frontend のテストの書き方

## この層で確かめること

Vitest + React Testing Library（jsdom）で、**画面や部品が API の応答に応じてどう描画され、操作でどの API を
どの引数で呼ぶか**を確かめる。API は mock するので、backend の振る舞いは確かめない（それは
`backend-testing` skill のルート単体テスト）。ログイン・権限・複数画面をまたぐ流れ・見た目は E2E
（`apps/e2e/CLAUDE.md`）に任せる。

| 確かめたいこと                                       | 書く場所                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------ |
| 部品の表示の分岐（空・エラー・権限による出し分け）   | 部品のテスト（`*.test.tsx` を部品の隣に）                          |
| 操作で呼ぶ API と引数、成功・失敗後の表示            | 部品のテスト                                                       |
| 画面遷移（リンク・送信後の移動）                     | ルートのテスト（`renderAt`）                                       |
| ライブラリに依存しない純粋なロジック（変換・判定）   | `model/` の関数のテスト（`*.test.ts`、描画しない）                 |
| 本物の backend を通した流れ・見た目                  | E2E（`apps/e2e/tests/`）                                           |

## 共通の道具（`src/__tests__/`）

- `setup.ts`: jest-dom の matcher、`matchMedia` の stub、テストごとの `cleanup`。自動で読まれる。
- `fixtures.ts`: `makeTask(overrides)`・`makeTaskList(items, total)`・`makeTaskComment(overrides)`・
  `makeUser(overrides)`・`makeUserList(items, total)`・`rpcResponse(body, { ok, status })`。
  RPC の応答は `rpcResponse` で作る（`client` の戻り値と同じ形になる）。エンティティを足したら、ここに
  `makeXxx` を足す。
- `render-route.tsx`: `renderAt(path)` が本物のルートツリーをインメモリ履歴で描画する。ルートの
  `QueryClientProvider` も一緒に載り、呼ぶたびに新しい QueryClient になる。

## API の mock

`@/shared/api` の `client` を `vi.mock` で差し替える。テストで使うエンドポイントだけを生やし、呼び出しを
確かめたいものは外側の `vi.fn()` に委譲する。

```tsx
const tasksGet = vi.fn();

vi.mock('@/shared/api', () => ({
  client: {
    tasks: Object.assign(
      { $get: (...args: unknown[]) => tasksGet(...args), $post: vi.fn() },
      { ':id': { $get: vi.fn(), $put: vi.fn(), $delete: vi.fn() } },
    ),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});
```

- `renderAt` で描画するときは、認証ゲートが `client.me.$get` を呼ぶので、`me` も生やして権限
  （`permissions`）を返す（`pages/tasks/ui/tasks-page.test.tsx` が実例）。
- 応答は `tasksGet.mockResolvedValue(rpcResponse(...))`。失敗は `rpcResponse(body, { ok: false, status: 409 })`。
- 呼び出しの引数は `expect(fn.mock.calls[0]?.[0]).toEqual({ param: { id } })` のように RPC の引数の形で確かめる。

## 描画

- 部品だけを描くときは `new QueryClient()` を `QueryClientProvider` で包む（テストごとに作る）。
  ルーターに依存する部品は `renderAt` で画面ごと描く。
- 操作は `userEvent.setup()` を使う（`fireEvent` より実際の操作に近い）。
- 非同期の表示は `findBy*` か `waitFor` で待つ。`setTimeout` で待たない。

### 取得に失敗したときの表示

`useQuery` は失敗を既定で 3 回再試行し、エラーの表示まで約 7 秒かかる。`findBy*` の既定の待ち時間（1 秒）にも、
テストの既定の制限時間（5 秒）にも間に合わない。

- 部品だけを描くときは、再試行を切る。待ち時間は既定のままでよい（`widgets/file-manager/ui/file-manager.test.tsx`・
  `pages/tasks/ui/task-comments.test.tsx` が実例）。

  ```tsx
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  ```

- `renderAt` で描くときは、QueryClient を差し替えられない。`findBy*` の待ち時間と、テストの制限時間（`it` の第 3 引数）の
  両方を延ばす（`pages/users/ui/users-page.test.tsx` が実例）。

  ```tsx
  it('shows the error state when the request fails', async () => {
    usersGet.mockResolvedValue(rpcResponse(null, { ok: false, status: 500 }));

    renderAt('/users');

    expect(
      await screen.findByText('ユーザー一覧の取得に失敗しました', {}, { timeout: 15000 }),
    ).toBeInTheDocument();
  }, 20000);
  ```

## 要素の引き方

- `getByRole(role, { name })` → `getByLabelText` → `getByText` の順に使う。E2E と同じ引き方にしておくと、
  画面の文言やアクセシブルな名前の崩れにも気付ける。
- `data-testid` は、名前で引けない要素（表全体・ダイアログの容器など）にだけ使う。

## してはいけないこと

- テストを通すために実装へテスト用の分岐を足さない（`NODE_ENV` で分ける等）。
- 落ちたテストの期待値を、実装の出力に合わせて書き換えない。まず実装を疑う。
- `.skip` / `.only` は lint で落ちる。抑止コメントで迂回しない。
