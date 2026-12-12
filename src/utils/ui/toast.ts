import { ref } from 'vue';

/** 轻量 toast：替代主面板 / 网络面板里打断流程的 window.alert */
export type ToastKind = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}

export const toasts = ref<ToastItem[]>([]);

let seq = 0;

function dismiss(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

/** 显示一条提示；同一文案短时间内不重复堆叠 */
export function showToast(text: string, kind: ToastKind = 'info', duration = 2800): number {
  const id = ++seq;
  const duplicate = toasts.value.find((t) => t.text === text);
  if (duplicate) {
    dismiss(duplicate.id);
  }
  toasts.value = [...toasts.value, { id, text, kind }];
  window.setTimeout(() => dismiss(id), duration);
  return id;
}

export { dismiss as dismissToast };
