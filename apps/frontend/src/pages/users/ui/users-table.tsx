import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { PaginationState } from '@tanstack/react-table';
import { useState } from 'react';

import { type User, UserRoleBadge, userListQuery } from '@/entities/user';
import { formatDateTime } from '@/shared/lib/utils';
import { ButtonLink } from '@/shared/ui/button-link';
import { DataTable, type DataTableColumnDef } from '@/shared/ui/data-table';

const DEFAULT_PAGE_SIZE = 20;

const columns: DataTableColumnDef<User>[] = [
  {
    accessorKey: 'userSub',
    header: 'ユーザー',
    cell: ({ row }) => (
      <Link
        to="/users/$userId"
        params={{ userId: row.original.id }}
        className="text-primary font-medium hover:underline"
      >
        {row.original.userSub}
      </Link>
    ),
  },
  {
    accessorKey: 'role',
    header: 'ロール',
    cell: ({ row }) => <UserRoleBadge role={row.original.role} />,
  },
  {
    id: 'createdAt',
    header: '作成日',
    cell: ({ row }) => formatDateTime(row.original.meta.createdAt),
  },
  {
    id: 'actions',
    header: '操作',
    cell: ({ row }) => (
      <div className="flex justify-end gap-2">
        <ButtonLink
          to="/users/$userId/edit"
          params={{ userId: row.original.id }}
          variant="outline"
          size="sm"
        >
          ロール変更
        </ButtonLink>
      </div>
    ),
  },
];

export function UsersTable() {
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: DEFAULT_PAGE_SIZE,
  });
  const { data, isPending, isError, error } = useQuery(
    // pagination（0 始まり）をワイヤの page（1 始まり）に読み替える。
    userListQuery({ page: pagination.pageIndex + 1, pageSize: pagination.pageSize }),
  );

  if (isPending) {
    return (
      <p className="text-muted-foreground text-sm" data-testid="users-table-loading">
        読み込み中...
      </p>
    );
  }

  if (isError) {
    return (
      <p className="text-destructive text-sm" data-testid="users-table-error">
        {error.message}
      </p>
    );
  }

  // 閲覧者自身の行が必ずあるので、tasks-table と違って空表示は持たない。
  return (
    <DataTable
      columns={columns}
      data={data.items}
      rowCount={data.total}
      pagination={pagination}
      onPaginationChange={setPagination}
      data-testid="users-table"
    />
  );
}
