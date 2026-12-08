import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { type Result, err, ok } from '@icasu/simple-result';

export type ConfigSecretError =
  | { readonly type: 'fetch-failed'; readonly cause: unknown }
  | { readonly type: 'invalid-format' };

/**
 * Secrets Manager のシークレット（値がすべて文字列の JSON オブジェクト）を、env と同じ形の
 * キー・値の組として読む。
 */
export async function readConfigSecret(
  secretId: string,
): Promise<Result<Record<string, string>, ConfigSecretError>> {
  const fetched = await fetchSecretString(secretId);
  if (!fetched.ok) return fetched;
  const vars = parseStringMap(fetched.value);
  return vars ? ok(vars) : err({ type: 'invalid-format' });
}

async function fetchSecretString(secretId: string): Promise<Result<string, ConfigSecretError>> {
  try {
    const res = await new SecretsManagerClient({}).send(
      new GetSecretValueCommand({ SecretId: secretId }),
    );
    // バイナリで保存されたシークレットは SecretString を持たない。
    return res.SecretString === undefined ? err({ type: 'invalid-format' }) : ok(res.SecretString);
  } catch (cause) {
    return err({ type: 'fetch-failed', cause });
  }
}

function parseStringMap(text: string): Record<string, string> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') return undefined;
    vars[key] = value;
  }
  return vars;
}
