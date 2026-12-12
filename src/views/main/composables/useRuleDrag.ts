/**
 * 规则拖拽：组内排序 / 跨组移动 / 按住 Alt 复制。
 *
 * 抽成 composable 的原因：这套状态机（dragState + dropTarget）有 6 个入口函数，
 * 全部围绕「谁在拖、落到哪」两个 ref 转，和 App.vue 的其余逻辑没有耦合。
 * 复制时二进制文件要另存一份 IDB 记录（否则删除任一规则会连带删掉另一份的文件），
 * 这条容易漏的规则也收在这里。
 */
import { ref } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../../types';
import { getEntry, putEntry } from '../../../utils/storage/responseCache';
import { t } from '../../../utils/i18n';
import { showToast } from '../../../utils/ui/toast';

interface DragState {
  groupIndex: number;
  index: number;
  key: string;
}
interface DropTarget {
  groupIndex: number;
  index: number;
  position: 'before' | 'after';
}

export function useRuleDrag(
  ajaxDataList: { value: AjaxDataListObject[] },
  persist: () => Promise<void>,
  requestCopy?: (sourceGroupId: string, ruleKey: string, targetGroupId: string) => void,
) {
  const dragState = ref<DragState | null>(null);
  const dropTarget = ref<DropTarget | null>(null);

  function dragCopy(event?: DragEvent): boolean {
    return !!event && (event.altKey || event.metaKey || event.ctrlKey);
  }

  function onRuleDragStart(groupIndex: number, item: DefaultInterfaceObject, event: DragEvent): void {
    const index = ajaxDataList.value[groupIndex]?.interfaceList.findIndex((rule) => rule.key === item.key) ?? 0;
    dragState.value = { groupIndex, index, key: item.key };
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copyMove';
      try {
        event.dataTransfer.setData('text/plain', item.key);
      } catch {
        /* noop */
      }
    }
  }

  function onRuleDragOver(groupIndex: number, index: number, position: 'before' | 'after'): void {
    if (!dragState.value) return;
    dropTarget.value = { groupIndex, index, position };
  }

  function dropIndicatorFor(groupIndex: number, index: number): 'before' | 'after' | null {
    const target = dropTarget.value;
    if (!dragState.value || !target) return null;
    if (target.groupIndex !== groupIndex || target.index !== index) return null;
    return target.position;
  }

  function resetDrag(): void {
    dragState.value = null;
    dropTarget.value = null;
  }

  async function duplicateRuleData(item: DefaultInterfaceObject): Promise<DefaultInterfaceObject> {
    const clone = JSON.parse(JSON.stringify(item)) as DefaultInterfaceObject;
    clone.key = 'copy-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const base = clone.alias || clone.requestDes || '';
    clone.alias = (base ? base + ' · ' : '') + t('ruleCopied');
    if (item.binaryKey) {
      try {
        const entry = await getEntry('blob', item.binaryKey);
        const blob = entry?.blob as Blob | undefined;
        if (blob) {
          const newKey = 'bin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
          await putEntry<'blob'>({
            key: newKey,
            type: 'blob',
            blob,
            hostname: entry?.hostname ?? '',
            ruleKey: newKey,
            mime: entry?.mime ?? (blob.type || 'application/octet-stream'),
            url: entry?.url ?? '',
          });
          clone.binaryKey = newKey;
        }
      } catch {
        /* IDB 不可用时保留原 key（两份规则共享文件，删除时另有引用检查） */
      }
    }
    return clone;
  }

  async function duplicateRule(groupIndex: number, key: string): Promise<void> {
    const group = ajaxDataList.value[groupIndex];
    const index = group?.interfaceList.findIndex((rule) => rule.key === key) ?? -1;
    if (!group || index < 0) return;
    const clone = await duplicateRuleData(group.interfaceList[index]!);
    group.collapsed = false;
    group.interfaceList.splice(index + 1, 0, clone);
    group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, clone.key])];
    await persist();
    showToast(t('ruleCopied'), 'success');
  }

  async function moveDragged(
    toGroup: number,
    toIndex: number,
    position: 'before' | 'after',
    copy: boolean,
  ): Promise<void> {
    const drag = dragState.value;
    resetDrag();
    if (!drag) return;
    const list = ajaxDataList.value;
    const sourceGroup = list[drag.groupIndex];
    const targetGroup = list[toGroup];
    if (!sourceGroup || !targetGroup) return;
    const sourceIndex = sourceGroup.interfaceList.findIndex((rule) => rule.key === drag.key);
    if (sourceIndex < 0) return;
    const sourceItem = sourceGroup.interfaceList[sourceIndex]!;
    let insertIndex = toIndex + (position === 'after' ? 1 : 0);

    if (copy) {
      if (drag.groupIndex !== toGroup && sourceGroup.id && targetGroup.id && requestCopy) {
        requestCopy(sourceGroup.id, sourceItem.key, targetGroup.id);
        return;
      }
      const clone = await duplicateRuleData(sourceItem);
      targetGroup.interfaceList.splice(insertIndex, 0, clone);
      targetGroup.collapsed = false;
      targetGroup.collapseActiveKeys = [...new Set([...targetGroup.collapseActiveKeys, clone.key])];
    } else if (drag.groupIndex === toGroup) {
      if (sourceIndex < insertIndex) {
        insertIndex -= 1;
      }
      if (insertIndex === sourceIndex) return;
      sourceGroup.interfaceList.splice(sourceIndex, 1);
      sourceGroup.interfaceList.splice(insertIndex, 0, sourceItem);
    } else {
      sourceGroup.interfaceList.splice(sourceIndex, 1);
      targetGroup.interfaceList.splice(insertIndex, 0, sourceItem);
      sourceGroup.collapseActiveKeys = sourceGroup.collapseActiveKeys.filter((key) => key !== sourceItem.key);
      targetGroup.collapsed = false;
      targetGroup.collapseActiveKeys = [...new Set([...targetGroup.collapseActiveKeys, sourceItem.key])];
    }
    await persist();
  }

  function onRuleDrop(groupIndex: number, index: number, position: 'before' | 'after', copy: boolean): void {
    void moveDragged(groupIndex, index, position, copy);
  }

  function onGroupDragOver(groupIndex: number): void {
    if (!dragState.value) return;
    const group = ajaxDataList.value[groupIndex];
    dropTarget.value = { groupIndex, index: group?.interfaceList.length ?? 0, position: 'after' };
  }

  function onGroupDrop(groupIndex: number, event: DragEvent): void {
    const group = ajaxDataList.value[groupIndex];
    void moveDragged(groupIndex, group?.interfaceList.length ?? 0, 'after', dragCopy(event));
  }

  return {
    dragState,
    dropTarget,
    dragCopy,
    onRuleDragStart,
    onRuleDragOver,
    dropIndicatorFor,
    resetDrag,
    duplicateRule,
    duplicateRuleData,
    moveDragged,
    onRuleDrop,
    onGroupDragOver,
    onGroupDrop,
  };
}
