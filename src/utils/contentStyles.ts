/** 注入到宿主页面的面板样式（迁移自原项目 content 脚本，必须运行时注入而非扩展 CSS） */
export const ACTION_BAR_CSS = `
/* 宿主页面上的右侧拦截面板：动作条 + iframe。
   配色由容器上的 data-at-skin 驱动，iframe 内部自己渲染主题；不再对容器做 filter: invert()。 */
.ajax-interceptor-container {
  --abar-bg: #ffffff;
  --abar-border: #e6e9ef;
  --abar-text: #1b2330;
  --abar-muted: #8a92a3;
  --abar-hover: #f4f6f9;
  --abar-green: #0f9d58;
  --abar-green-soft: #eafaf1;
  --abar-green-border: #b7ebd0;
  display: flex;
  flex-direction: column;
  height: 100% !important;
  width: min(580px, 100vw) !important;
  min-width: 1px !important;
  position: fixed !important;
  inset: 0px 0px auto auto !important;
  z-index: 2147483647 !important;
  transform: translateX(0px) !important;
  transition: transform .28s ease, width .3s ease, height .3s ease !important;
  box-shadow: rgba(15, 23, 42, .16) 0 0 0 1px, rgba(15, 23, 42, .18) 0 8px 32px !important;
  background: var(--abar-bg);
  color: var(--abar-text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
}
.ajax-interceptor-container.is-mini {
  border-radius: 8px;
}
.ajax-interceptor-container.is-mini .ajax-interceptor-iframe {
  display: none !important;
}
.ajax-interceptor-container.is-mini .ajax-interceptor-action-bar {
  border-bottom: 0;
  cursor: grab;
  touch-action: none;
}
.ajax-interceptor-container.is-mini .abar-icon,
.ajax-interceptor-container.is-mini .abar-toggle {
  cursor: pointer;
}
.ajax-interceptor-container.is-mini.is-mini-dragging .ajax-interceptor-action-bar {
  cursor: grabbing;
}
.ajax-interceptor-container.is-mini-dragging,
.ajax-interceptor-container.is-mini-dragging * {
  user-select: none !important;
}
.ajax-interceptor-resize {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 4;
  width: 7px;
  cursor: col-resize;
  touch-action: none;
}
.ajax-interceptor-resize::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 2px;
  width: 2px;
  height: 36px;
  margin-top: -18px;
  border-radius: 999px;
  background: var(--abar-border);
  opacity: .65;
  transition: background-color .15s, opacity .15s;
}
.ajax-interceptor-resize:hover::after,
.ajax-interceptor-container.is-resizing .ajax-interceptor-resize::after {
  background: var(--abar-green);
  opacity: 1;
}
.ajax-interceptor-container.is-left-anchor .ajax-interceptor-resize {
  right: 0;
  left: auto;
}
.ajax-interceptor-container.is-left-anchor .ajax-interceptor-resize::after {
  right: 2px;
  left: auto;
}
.ajax-interceptor-container.is-mini .ajax-interceptor-resize {
  display: none;
}
.ajax-interceptor-container.is-resizing,
.ajax-interceptor-container.is-resizing * {
  cursor: col-resize !important;
  user-select: none !important;
}
.ajax-interceptor-container.is-resizing {
  transition: none !important;
}
.ajax-interceptor-container.is-resizing .ajax-interceptor-iframe {
  pointer-events: none;
}
.ajax-interceptor-container[data-at-skin='dark'] {
  --abar-bg: #161a21;
  --abar-border: #272e39;
  --abar-text: #e9ecf2;
  --abar-muted: #8b94a4;
  --abar-hover: #1c2531;
  --abar-green: #4ade80;
  --abar-green-soft: #10261a;
  --abar-green-border: #1f5138;
  box-shadow: rgba(0, 0, 0, .55) 0 0 0 1px, rgba(0, 0, 0, .6) 0 12px 40px !important;
}
.ajax-interceptor-action-bar {
  box-sizing: border-box;
  flex: none;
  height: 38px;
  min-height: 38px;
  padding: 0 8px 0 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  background: var(--abar-bg);
  border-bottom: 1px solid var(--abar-border);
  color: var(--abar-text);
}
.abar-left, .abar-right { display: flex; align-items: center; gap: 2px; min-width: 0; }
.abar-left { flex: 1 1 auto; overflow: hidden; }
.abar-right { flex: none; }
.abar-brand { display: inline-flex; align-items: center; gap: 7px; margin-right: 6px; min-width: 0; }
.abar-logo {
  display: inline-flex; align-items: center; justify-content: center;
  flex: none; width: 22px; height: 22px; border-radius: 6px;
  background: #1266d8; color: #fff;
}
.abar-title {
  overflow: hidden; color: var(--abar-text); font-size: 12px; font-weight: 650;
  white-space: nowrap; text-overflow: ellipsis;
}
.abar-toggle {
  display: inline-flex; align-items: center; gap: 5px;
  height: 22px; padding: 0 8px; border: 1px solid var(--abar-green-border); border-radius: 999px;
  background: var(--abar-green-soft); color: var(--abar-green);
  font-size: 10px; font-weight: 700; letter-spacing: .04em; white-space: nowrap; cursor: pointer;
  transition: background-color .15s, border-color .15s, color .15s;
}
.abar-toggle:hover { border-color: var(--abar-green); }
.abar-toggle.off { border-color: var(--abar-border); background: var(--abar-hover); color: var(--abar-muted); }
.abar-toggle-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.abar-icon {
  position: relative;
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: var(--abar-muted); cursor: pointer;
  transition: background-color .15s, color .15s;
}
.abar-icon:hover { background: var(--abar-hover); color: var(--abar-text); }
.abar-close:hover { background: rgba(208, 48, 80, .12); color: #d03050; }
.ajax-interceptor-new::after {
  content: '';
  position: absolute; top: 3px; right: 3px;
  width: 5px; height: 5px; border-radius: 50%; background: #f5222d;
  box-shadow: 0 0 0 1px var(--abar-bg);
}
.ajax-interceptor-iframe {
  display: block;
  flex: 1 1 auto;
  border: 0;
  width: 100%;
  height: calc(100% - 38px);
  min-height: 0;
  background: var(--abar-bg);
}
.at-icon { display: inline-block; vertical-align: -.15em; }
.ajax-interceptor-action-bar.is-mini .ajax-interceptor-hide-mini { display: none !important; }
.ajax-interceptor-action-bar.is-mini .abar-secondary { display: none !important; }
.ajax-interceptor-action-bar.is-mini .abar-brand { margin-right: 0; }
`;
