import type { DropdownOption } from 'naive-ui';
import { h } from 'vue';
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t } from '../../../utils/i18n';

/** 「添加规则」下拉只有两个动作：请求改写 / 响应。 */
export type AddRuleKey = 'request' | 'response';

export function addRuleOptions(): DropdownOption[] {
  return [
    { label: t('rwAddRequest'), key: 'request', icon: () => h(AppIcon, { name: 'code', size: 14 }) },
    { label: t('rwAddResponse'), key: 'response', icon: () => h(AppIcon, { name: 'layers', size: 14 }) },
  ];
}
