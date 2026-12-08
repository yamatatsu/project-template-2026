import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { readConfigSecret } from './config-secret.ts';

const send = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    send = send;
  },
  GetSecretValueCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

afterEach(() => {
  send.mockReset();
});

describe('readConfigSecret', () => {
  it('文字列値だけの JSON オブジェクトをキー・値の組として返す', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ APP_BASE_URL: 'https://example.com' }),
    });

    const res = await readConfigSecret('secret-id');

    expect(res).toEqual({ ok: true, value: { APP_BASE_URL: 'https://example.com' } });
    expect(send.mock.calls[0]?.[0]).toMatchObject({ input: { SecretId: 'secret-id' } });
  });

  it.each([
    ['JSON でない', 'not-json'],
    ['オブジェクトでない', '["a"]'],
    ['文字列でない値を含む', JSON.stringify({ PORT: 3000 })],
  ])('%s値は invalid-format', async (_, secretString) => {
    send.mockResolvedValue({ SecretString: secretString });

    expect(await readConfigSecret('secret-id')).toEqual({
      ok: false,
      error: { type: 'invalid-format' },
    });
  });

  it('バイナリのシークレット（SecretString なし）は invalid-format', async () => {
    send.mockResolvedValue({ SecretBinary: new Uint8Array() });

    expect(await readConfigSecret('secret-id')).toEqual({
      ok: false,
      error: { type: 'invalid-format' },
    });
  });

  it('取得の失敗は throw せず fetch-failed で返す', async () => {
    const cause = new Error('AccessDenied');
    send.mockRejectedValue(cause);

    expect(await readConfigSecret('secret-id')).toEqual({
      ok: false,
      error: { type: 'fetch-failed', cause },
    });
  });
});
