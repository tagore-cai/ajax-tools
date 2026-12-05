/**
 * naive-ui 主题覆盖 —— 与 CSS 令牌（01-tokens）同一套主色，且必须跟着皮肤走。
 *
 * 为什么需要它：naive 默认 primary 是绿色，会让「按钮绿 / 品牌蓝 / focus 绿框 / tab 绿线」
 * 同时出现。逐个组件写 CSS 覆盖既啰嗦又容易漏（focus 边框、tab 下划线、checkbox 勾选、
 * switch 轨道都是 primary 的派生色）。这里一次性从主题层改掉，各面板用 n-config-provider 包住根节点。
 *
 * 为什么要按皮肤分支：原先是一份写死的静态对象，深浅两套皮肤都吃 #2080f0，
 * 于是暗色下出现两种蓝 —— 自绘控件用 `--at-accent: #5a9dff`，
 * naive 的开关 / 勾选框 / tab / 输入框焦点还是 #2080f0（暗底上只有 4.49，肉眼可见更闷）。
 * 现在 LIGHT / DARK 与 01-tokens 的两组令牌一一对应。
 *
 * 浅色主色为什么从 #2080f0 压到 #1266d8：它同时承担两个角色，旧值两个都不合格 ——
 * 当文字（51 处）落在 surface-3 只有 3.43；当按钮底色配白字只有 3.88（按钮 12px，按正文算需 4.5）。
 * #1266d8 是同色相压暗一档：文字最差 4.73、白字 5.36。
 * 暗色侧不压暗：naive 在暗色下把 primary 按钮文字换成中性黑，亮蓝 #5a9dff 压黑字已有 7.70。
 */
import { computed } from 'vue';
import type { GlobalThemeOverrides } from 'naive-ui';
import { isDark } from './skin';

/** 与 CSS 令牌同源：--at-accent / --at-accent-hover / --at-accent-pressed */
const LIGHT = {
  primaryColor: '#1266d8',
  hover: '#136de6',
  pressed: '#1059bc',
};

const DARK = {
  primaryColor: '#5a9dff',
  hover: '#7cb2ff',
  pressed: '#3f86f0',
};

export const themeOverrides = computed<GlobalThemeOverrides>(() => {
  const palette = isDark.value ? DARK : LIGHT;
  return {
    common: {
      primaryColor: palette.primaryColor,
      primaryColorHover: palette.hover,
      primaryColorPressed: palette.pressed,
      infoColor: palette.primaryColor,
      infoColorHover: palette.hover,
      infoColorPressed: palette.pressed,
      // Suppl 是叠加态（波纹 / 半选）用的派生色，不给它显式值会让暗色回退到内置绿系主色
      primaryColorSuppl: palette.hover,
      infoColorSuppl: palette.hover,
      borderRadius: '6px',
      borderRadiusSmall: '4px',
    },
  };
});
