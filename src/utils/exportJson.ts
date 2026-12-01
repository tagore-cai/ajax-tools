/** 迁移自 main/utils/exportJson.tsx */
export function exportJSON(title: string, data: unknown): void {
  const dataStr = data ? JSON.stringify(data, null, 2) : '';
  const blob = new Blob([dataStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
