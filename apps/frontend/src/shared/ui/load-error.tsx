import type { ReactNode } from 'react';

import { Button } from '@/shared/ui/button';

type LoadErrorProps = {
  message: string;
  onRetry: () => void;
  /** 再試行のほかに、この画面から抜ける操作。 */
  children?: ReactNode;
  'data-testid'?: string;
};

/** 表示するデータを一度も取得できなかったときの表示。取得済みのデータがあるなら、これに替えずに残す。 */
export function LoadError({ message, onRetry, children, 'data-testid': testId }: LoadErrorProps) {
  return (
    <div className="flex flex-col items-start gap-4" data-testid={testId}>
      <p role="alert" className="text-destructive text-sm">
        {message}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={onRetry}>
          再試行
        </Button>
        {children}
      </div>
    </div>
  );
}
