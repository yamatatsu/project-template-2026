import { useId, useState } from 'react';

import { Button } from '@/shared/ui/button';
import { Label } from '@/shared/ui/label';
import { Textarea } from '@/shared/ui/textarea';

import { usePostTaskComment } from '../api/task-comments';
import { taskCommentFormSchema } from '../model/task-comment';

export function TaskCommentForm({ taskId }: { taskId: string }) {
  const inputId = useId();
  const errorId = useId();
  const [body, setBody] = useState('');
  const [inputError, setInputError] = useState<string>();
  const postMutation = usePostTaskComment(taskId);

  const submit = () => {
    const parsed = taskCommentFormSchema.safeParse({ body });
    setInputError(parsed.error?.issues[0]?.message);
    if (!parsed.success) {
      // 前の投稿の失敗が残っていると、入力の誤りと並んで出てしまう。
      postMutation.reset();
      return;
    }
    postMutation.mutate(parsed.data, { onSuccess: () => setBody('') });
  };

  // 通信そのものの失敗では、ブラウザごとの英語の文言が入るので、mutation の error は表示しない。
  const error = inputError ?? (postMutation.isError ? 'コメントの投稿に失敗しました' : undefined);

  return (
    <form
      className="flex flex-col items-start gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Label htmlFor={inputId}>コメントを入力</Label>
      <Textarea
        id={inputId}
        value={body}
        // 送信中に書き足した分は、成功したときに消えてしまう。
        readOnly={postMutation.isPending}
        onChange={(e) => {
          setBody(e.target.value);
          setInputError(undefined);
        }}
        aria-invalid={inputError !== undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {!navigator.webdriver && (
        <p className="text-muted-foreground text-xs">{body.length} / 2000 文字</p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <Button type="submit" disabled={postMutation.isPending}>
        投稿
      </Button>
    </form>
  );
}
