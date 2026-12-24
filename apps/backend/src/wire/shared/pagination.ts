import { z } from 'zod';

// クエリ文字列は常に string で届くので、境界で number までパースする。
// 上限は業務ルールではなく境界の防御: pageSize はレスポンス行数が際限なく膨らむのを、page は
// 不正に巨大な OFFSET が SQL に流れるのを防ぐ。
const boundedIntParam = (fallback: number, max: number) =>
  z
    .string()
    .regex(/^\d+$/)
    .default(String(fallback))
    .transform(Number)
    .pipe(z.number().min(1).max(max));

/** ページングする一覧（GET）に共通のクエリ。 */
export const paginationQuerySchema = z.object({
  page: boundedIntParam(1, 100_000),
  pageSize: boundedIntParam(20, 100),
});
