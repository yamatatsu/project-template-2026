import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';

import { taskKeys } from '@/entities/task';
import { client } from '@/shared/api';

import type { TaskCommentInput } from '../model/task-comment';

/** タスクのコメント（投稿の古い順・全件）の query options。 */
export function taskCommentsQuery(taskId: string) {
  return queryOptions({
    queryKey: taskCommentsKey(taskId),
    queryFn: async () => {
      const res = await client.tasks[':id'].comments.$get({ param: { id: taskId } });
      if (!res.ok) throw new Error('コメントの取得に失敗しました');
      return res.json();
    },
  });
}

export function usePostTaskComment(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (json: TaskCommentInput) => {
      const res = await client.tasks[':id'].comments.$post({ param: { id: taskId }, json });
      if (!res.ok) throw new Error('コメントの投稿に失敗しました');
      return res.json();
    },
    // 一覧の取り直しは待たない（返さない）。投稿は済んでいるので、送信中の表示を引き延ばさない。
    onSuccess: async () => {
      // 最初の読み込みの途中だと、invalidate は投稿前に始まった取得に相乗りし、投稿が一覧に出ない。
      await queryClient.cancelQueries({ queryKey: taskCommentsKey(taskId) });
      void queryClient.invalidateQueries({ queryKey: taskCommentsKey(taskId) });
    },
  });
}

// 詳細の key の下に置き、タスクの削除で詳細の query と一緒に取り除かれるようにする。残ると、消えたタスクの
// コメントを取り直して 404 の再試行が続き、削除後の画面遷移が待たされる（features/delete-task）。
function taskCommentsKey(taskId: string) {
  return [...taskKeys.detail(taskId), 'comments'] as const;
}
