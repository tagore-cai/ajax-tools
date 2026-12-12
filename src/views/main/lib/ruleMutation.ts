/**
 * 子组件修改规则 / 分组的唯一入口。
 *
 * 组件只表达“把这条规则改成什么样”，由 App 负责按 key 找到当前对象并持久化：
 * 子组件不碰 storage，也不会拿着过期引用去覆盖列表。
 */
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../../types';

export type RuleMutator = (rule: DefaultInterfaceObject, change: (rule: DefaultInterfaceObject) => void) => void;
export type GroupMutator = (group: AjaxDataListObject, change: (group: AjaxDataListObject) => void) => void;
