import { vi } from 'vite-plus/test';

/** logger は process.stdout に 1 行 1 JSON で書く。書き込みを横取りしてレコードとして読む。 */
export function captureStdout(): { records: () => Record<string, unknown>[] } {
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  return {
    records: () =>
      spy.mock.calls
        .flatMap((call) => String(call[0]).split('\n'))
        .filter((line) => line !== '')
        .map(parseRecord),
  };
}

function parseRecord(line: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`log line is not a JSON object: ${line}`);
  }
  return Object.fromEntries(Object.entries(parsed));
}
