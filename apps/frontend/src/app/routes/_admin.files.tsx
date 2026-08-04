import { createFileRoute } from '@tanstack/react-router';

// コンポーネント本体は _admin.files.lazy.tsx に分離し、TanStack Router のファイル分割
// （createLazyFileRoute）で /files ルートを遅延ロードする。@svar-ui/react-filemanager 一式
// （react-core / react-menu / react-grid を引き込む）を初期バンドルから外すため
// （ADR 0001）。
export const Route = createFileRoute('/_admin/files')({});
