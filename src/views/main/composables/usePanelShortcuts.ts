/** 面板快捷键与 Document PiP 形态同步。 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';
import { isTypingTarget } from '../../../utils/ui/keyboard';

interface SearchFocusTarget {
  focusSearch(): void;
}

export function usePanelShortcuts(topbar: Ref<SearchFocusTarget | null>) {
  const pipMode = ref(new URLSearchParams(location.search).has('pip'));

  /** content script 把 iframe 搬进 / 搬出 Document PiP 时通知本页切换“独立/嵌入”形态 */
  function onWindowMessage(event: MessageEvent): void {
    const data = event.data as { type?: string; on?: boolean } | null;
    if (data?.type !== 'ajaxTools_pip') return;
    pipMode.value = !!data.on;
  }

  /** ⌘/Ctrl+K 聚焦搜索；不带修饰键的 "/" 也可以 */
  function onGlobalKeydown(event: KeyboardEvent): void {
    // 弹窗 / 抽屉打开时不抢快捷键：搜索框在遮罩后面，聚焦过去反而会让人以为失焦
    if (document.querySelector('.n-modal-container, .n-drawer-container')) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === 'k') {
      event.preventDefault();
      topbar.value?.focusSearch();
      return;
    }
    if (key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      topbar.value?.focusSearch();
    }
  }

  onMounted(() => {
    window.addEventListener('message', onWindowMessage);
    document.addEventListener('keydown', onGlobalKeydown);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('message', onWindowMessage);
    document.removeEventListener('keydown', onGlobalKeydown);
  });

  return { pipMode };
}
