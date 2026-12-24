import { UsersTable } from './users-table';

export function UsersPage() {
  return (
    <div className="flex flex-col gap-4 p-6">
      <h1 className="text-2xl font-bold">ユーザー</h1>
      <UsersTable />
    </div>
  );
}
