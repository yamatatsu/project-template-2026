import { useEffect } from 'react';

import { Button } from '@/shared/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select';

const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50];

/** 0 始まりのページ番号と 1 ページの件数。 */
export type PagerState = {
  pageIndex: number;
  pageSize: number;
};

type PagerProps = {
  total: number;
  pagination: PagerState;
  onPaginationChange: (pagination: PagerState) => void;
  pageSizeOptions?: number[];
};

/** サーバサイドページネーションの一覧に添えるページャ。表なら {@link DataTable} が内蔵している。 */
export function Pager({
  total,
  pagination,
  onPaginationChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
}: PagerProps) {
  const { pageIndex, pageSize } = pagination;
  const pageCount = Math.ceil(total / pageSize);

  useEffect(() => {
    // 最終ページの行が削除などで消えると現在ページが範囲外になり得るので、最終ページへ戻す。
    const lastPageIndex = Math.max(0, pageCount - 1);
    if (pageIndex > lastPageIndex) {
      onPaginationChange({ pageIndex: lastPageIndex, pageSize });
    }
  }, [pageCount, pageIndex, pageSize, onPaginationChange]);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2" data-testid="pager">
      <p className="text-muted-foreground text-sm">全 {total} 件</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-sm">表示件数</span>
          <Select
            value={String(pageSize)}
            // 表示件数を変えると既存のページ割りは意味を失うので 1 ページ目に戻す。
            onValueChange={(value) => onPaginationChange({ pageIndex: 0, pageSize: Number(value) })}
          >
            <SelectTrigger size="sm" data-testid="pager-page-size">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {pageSizeOptions.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <span className="text-sm">
          {pageIndex + 1} / {pageCount} ページ
        </span>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPaginationChange({ pageIndex: pageIndex - 1, pageSize })}
            disabled={pageIndex <= 0}
          >
            前へ
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPaginationChange({ pageIndex: pageIndex + 1, pageSize })}
            disabled={pageIndex >= pageCount - 1}
          >
            次へ
          </Button>
        </div>
      </div>
    </div>
  );
}
