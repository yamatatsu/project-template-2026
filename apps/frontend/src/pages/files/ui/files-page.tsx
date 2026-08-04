import { FileManagerWidget } from '@/widgets/file-manager';

// Filemanager は class/style/css を受け取らず、親に明示的な高さを要求する
// （SVAR の制約）。ラッパ div でスコープし、ページを h-full で組む。
export function FilesPage() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 p-6">
      <h1 className="text-2xl font-bold">ファイル</h1>
      <div className="h-full min-h-0 flex-1">
        <FileManagerWidget />
      </div>
    </div>
  );
}
