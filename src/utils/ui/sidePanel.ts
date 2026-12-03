/**
 * 宿主侧栏开关的唯一决策实现。
 *
 * 两个入口（U-Network 工具栏按钮、扩展图标）都按「当前是否可见」取反，
 * 不能各自写一份 —— 之前图标入口写死 visible:true，点第二次只会再打开一次，
 * 看起来就是「关不掉」。
 */

/** 下次切换后的目标可见性：未知/未设置视为「当前收起」 */
export function nextIframeVisible(current: boolean | undefined | null): boolean {
  return current !== true;
}
