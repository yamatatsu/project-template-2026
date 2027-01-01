import type { InferRequestType, InferResponseType } from 'hono/client';
import { z } from 'zod';

import type { client } from '@/shared/api';

type CommentsEndpoint = (typeof client.tasks)[':id']['comments'];

export type TaskComment = InferResponseType<CommentsEndpoint['$get'], 200>['items'][number];
export type TaskCommentInput = InferRequestType<CommentsEndpoint['$post']>['json'];

/** 送信前の即時フィードバック用。サーバは受信時に独立に検証する。 */
export const taskCommentFormSchema = z.object({
  body: z
    .string()
    .refine((body) => body.trim() !== '', 'コメントを入力してください')
    .max(2000, 'コメントは2000文字以内で入力してください'),
});
