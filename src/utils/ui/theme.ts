/**
 * naive-ui 主题覆盖 —— 全扩展统一主色 #2080f0。
 *
 * 为什么需要它：naive 默认 primary 是绿色，会让「按钮绿 / 品牌蓝 / focus 绿框 / tab 绿线」
 * 同时出现。逐个组件写 CSS 覆盖既啰嗦又容易漏（focus 边框、tab 下划线、checkbox 勾选、
 * switch 轨道都是 primary 的派生色）。这里一次性从主题层改掉，各面板用 n-config-provider 包住根节点。
 */
import type { GlobalThemeOverrides } from 'naive-ui';

export const themeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#2080f0',
    primaryColorHover: '#3d91f2',
    primaryColorPressed: '#1a6fd0',
    primaryColorSuppl: '#3d91f2',
    infoColor: '#2080f0',
    infoColorHover: '#3d91f2',
    infoColorPressed: '#1a6fd0',
    borderRadius: '6px',
    borderRadiusSmall: '4px',
  },
};
