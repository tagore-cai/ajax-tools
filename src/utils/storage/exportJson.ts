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

/** 通用下载：zip 备份等二进制用它（exportJSON 只处理 JSON） */
export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  // 立刻 revoke 会让部分浏览器取消下载，延后一拍
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
