// 記録メタデータ（版・監査タイムスタンプ）はドメインに持たせない（entities/task.ts と同じ規約）。
export type TaskComment = {
  id: string;
  taskId: string;
  // 入力されたままの本文。改行や前後の空白も書き手の表現なので整形しない。
  body: string;
  createdBy: string;
};

export type TaskCommentCreateCommand = {
  taskId: string;
  body: string;
  createdBy: string;
};

/** 命令から新規 TaskComment を組み立てる純粋関数。id は実行時コンテキストとして外から注入する。 */
export function createTaskComment(
  command: TaskCommentCreateCommand,
  { id }: { id: string },
): TaskComment {
  return { id, ...command };
}
