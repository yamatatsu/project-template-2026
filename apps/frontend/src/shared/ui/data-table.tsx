import {
  type CellData,
  type ColumnDef,
  flexRender,
  type RowData,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';

import { Pager, type PagerState } from '@/shared/ui/pager';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table';

// TanStack Table は使う機能を明示登録した分だけ API が生える。ページ割りはサーバと Pager が担うので、
// 追加の機能は要らない。
const dataTableFeatures = tableFeatures({});

type DataTableFeatures = typeof dataTableFeatures;

export type DataTableColumnDef<
  TData extends RowData,
  TValue extends CellData = CellData,
> = ColumnDef<DataTableFeatures, TData, TValue>;

type DataTableProps<TData extends RowData> = {
  columns: DataTableColumnDef<TData>[];
  // 現在ページの行だけを渡す。全件は rowCount で伝える（ページ割りはサーバ側）。
  data: TData[];
  rowCount: number;
  pagination: PagerState;
  onPaginationChange: (pagination: PagerState) => void;
  pageSizeOptions?: number[];
  'data-testid'?: string;
};

/**
 * データ配列を行に展開して見せる「データテーブル」の共通コンポーネント（サーバサイドページネーション前提）。
 *
 * 推奨利用シーン: **一覧・検索結果など、取得したデータを表形式で表示するすべての画面**。列は
 * `DataTableColumnDef<TData>[]` で宣言し、`data`（現在ページの行）と `rowCount`（全件数）を渡す。ページャ UI・
 * ページ数算出・ページ範囲外補正は内蔵の {@link Pager} が受け持つので、各画面で作り込まない。
 *
 * 使わない場合: 行が固定的な静的表・レイアウト目的の表は、素の {@link Table}（`@/shared/ui/table`）で書く。
 *
 * 設計メモ: ページング状態は呼び出し側が所有する（query key が pagination に依存するため prop で受け取る）。
 * ローディング/エラー/空表示は testid・文言がスライスごとに異なるため、ここには持たず呼び出し側に委ねる。
 */
export function DataTable<TData extends RowData>({
  columns,
  data,
  rowCount,
  pagination,
  onPaginationChange,
  pageSizeOptions,
  'data-testid': dataTestid,
}: DataTableProps<TData>) {
  const table = useTable({
    features: dataTableFeatures,
    data,
    columns,
  });

  return (
    <div className="flex flex-col gap-4">
      <Table data-testid={dataTestid}>
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead key={header.id}>
                  {header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getAllCells().map((cell) => (
                <TableCell key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Pager
        total={rowCount}
        pagination={pagination}
        onPaginationChange={onPaginationChange}
        pageSizeOptions={pageSizeOptions}
      />
    </div>
  );
}
