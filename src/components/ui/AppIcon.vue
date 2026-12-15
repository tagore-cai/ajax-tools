<template>
  <svg
    class="at-icon"
    :width="props.size"
    :height="props.size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="props.strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    v-html="paths[props.name] ?? paths.info"
  />
</template>

<script setup lang="ts">
/**
 * 统一图标组件：内联 SVG，16px 网格、1.75 描边、currentColor。
 *
 * 为什么不用 iconfont：字体图标需要额外注入 3 个字体文件 + CSS（每一帧页面都要加载），
 * 且基线/字重/颜色跟随字体渲染，和按钮里的文本混排时会跳。内联 SVG 随组件打包、
 * 可继承 currentColor、可精确对齐，也顺手去掉了 manifest 里的字体资源。
 */
const props = withDefaults(
  defineProps<{
    name: string;
    size?: number | string;
    strokeWidth?: number;
  }>(),
  {
    size: 16,
    strokeWidth: 1.75,
  },
);

const paths: Record<string, string> = {
  brand: '<path d="M5 7h14m-4-4 4 4-4 4M19 17H5m4-4-4 4 4 4"/>',
  search: '<circle cx="11" cy="11" r="6.6"/><path d="m20 20-4.3-4.3"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  minus: '<path d="M5.5 12h13"/>',
  more: '<circle cx="5.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.15" fill="currentColor" stroke="none"/>',
  settings:
    '<path d="M4 6.5h16M4 12h16M4 17.5h16"/><circle cx="9" cy="6.5" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="7.5" cy="17.5" r="2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20.8 13.2A8.5 8.5 0 1 1 10.8 3.2a6.8 6.8 0 0 0 10 10Z"/>',
  trash: '<path d="M4 6.5h16M9 6.5V4.4h6v2.1M6.5 6.5 7.4 20h9.2l.9-13.5M10 10.5v5.5M14 10.5v5.5"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.6 3.4a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  'chevron-right': '<path d="m9.5 6 6 6-6 6"/>',
  'chevron-up': '<path d="m6 14.5 6-6 6 6"/>',
  grip: '<circle cx="9" cy="6" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.15" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.15" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  'eye-off':
    '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/><path d="m4 4 16 16"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
  'chevron-down': '<path d="m6 9.5 6 6 6-6"/>',
  'arrow-up': '<path d="M12 19V5"/><path d="m6.5 10.5 5.5-5.5 5.5 5.5"/>',
  'arrow-down': '<path d="M12 5v14"/><path d="m6.5 13.5 5.5 5.5 5.5-5.5"/>',
  save: '<path d="M5 4.5h11l3.5 3.5v12h-14.5Z"/><path d="M8.5 4.5v5h7v-5M8.5 20v-6.5h7V20"/>',
  book: '<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v15H7a2.5 2.5 0 0 0-2.5 2.5Z"/><path d="M4.5 5.5v15"/>',
  filter: '<path d="M4 5h16l-6.2 7.2V18l-3.6 1.8v-7.6Z"/>',
  scope: '<circle cx="12" cy="12" r="8.4"/><path d="M3.6 12h16.8M12 3.6a13 13 0 0 1 0 16.8 13 13 0 0 1 0-16.8Z"/>',
  play: '<path d="M8.5 5.4v13.2L19 12Z"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
  'panel-right': '<rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><path d="M15 4.5v15"/>',
  'panel-left': '<rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><path d="M9 4.5v15"/>',
  split: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><path d="M12 4.5v15"/>',
  pip: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><rect x="11.5" y="11" width="7" height="6" rx="1.2"/>',
  message: '<path d="M20.5 11.5a8 8 0 0 1-8 8H5l-2.5 2.5v-13a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/>',
  power: '<path d="M12 3v8"/><path d="M6.2 6.2a8 8 0 1 0 11.6 0"/>',
  download: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/>',
  upload: '<path d="M12 20V9"/><path d="m7.5 13.5 4.5-4.5 4.5 4.5"/><path d="M5 4h14"/>',
  help: '<circle cx="12" cy="12" r="8.6"/><path d="M9.5 9.2a2.6 2.6 0 1 1 4.1 2.2c-.9.6-1.6 1.1-1.6 2.4"/><path d="M12 17.4h.01"/>',
  external:
    '<path d="M14 4h6v6"/><path d="m20 4-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="M20 6.5 9.2 17.3 4 12.1"/>',
  alert: '<path d="M12 4 3.2 20h17.6Z"/><path d="M12 10v4.2M12 17.2h.01"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.2M12 7.8h.01"/>',
  zap: '<path d="M13.2 2.5 4.5 14h6.3l-1 7.5L19 9.5h-6.2Z"/>',
  activity: '<path d="M3 12h3.6l2.2-7.2 4.1 14.4 2.1-7.2H21"/>',
  code: '<path d="m8 6.5-5 5.5 5 5.5M16 6.5l5 5.5-5 5.5"/>',
  file: '<path d="M14 3.5H6.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9Z"/><path d="M14 3.5V9h5.5"/>',
  format: '<path d="M4.5 5.5h9M9 5.5V19M15 12h5M17.5 9.5V19"/>',
  copy: '<rect x="9" y="9" width="10.5" height="10.5" rx="2"/><path d="M6 15V5.5a2 2 0 0 1 2-2h9.5"/>',
  layers:
    '<path d="m12 3.5 8.5 4.7-8.5 4.7-8.5-4.7Z"/><path d="m3.5 12.7 8.5 4.7 8.5-4.7"/><path d="m3.5 17.2 8.5 4.7 8.5-4.7"/>',
  inbox:
    '<path d="M4 13.5h4l1.6 2.6h4.8l1.6-2.6h4"/><path d="M5.5 5.5h13l2 8v4.4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V13.5Z"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5v4.8h4.8"/><path d="M12 7v5l3.5 2"/>',
  'zoom-in': '<circle cx="11" cy="11" r="6.6"/><path d="m20 20-4.3-4.3M11 8.4v5.2M8.4 11h5.2"/>',
  'zoom-out': '<circle cx="11" cy="11" r="6.6"/><path d="m20 20-4.3-4.3M8.4 11h5.2"/>',
  maximize: '<path d="M9 4.5H4.5V9M15 4.5h4.5V9M9 19.5H4.5V15M15 19.5h4.5V15"/>',
  github:
    '<path fill="currentColor" stroke="none" d="M12 2.2a9.8 9.8 0 0 0-3.1 19.1c.5.1.7-.2.7-.5v-1.7c-2.7.6-3.3-1.2-3.3-1.2-.5-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.2-.2-4.5-1.1-4.5-4.9 0-1.1.4-2 1-2.7-.1-.2-.4-1.3.1-2.7 0 0 .8-.3 2.7 1a9.3 9.3 0 0 1 4.9 0c1.9-1.3 2.7-1 2.7-1 .5 1.4.2 2.5.1 2.7.6.7 1 1.6 1 2.7 0 3.8-2.3 4.7-4.5 4.9.3.3.6.9.6 1.8v2.7c0 .3.2.6.7.5A9.8 9.8 0 0 0 12 2.2Z"/>',
};
</script>
