/**
 * Document PiP 能力探测。
 *
 * 与 capture/capabilities.ts 同一思路：**能力缺失就别让按钮出现**。
 * 以前是按钮照旧显示、点下去弹一句 `alert('Your browser does not currently support …')` ——
 * 一个只有「知道了」的模态框，既打断操作，也不告诉用户下一步该做什么。
 * Chrome 114+ 才有这个 API，Firefox / Safari 上按钮本身就是个死胡同。
 */
interface PipApi {
  requestWindow: (options: { width: number; height: number }) => Promise<Window>;
}

function pipApi(): PipApi | undefined {
  return (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture;
}

export function supportsDocumentPip(): boolean {
  return typeof pipApi()?.requestWindow === 'function';
}

/**
 * 把面板搬进 Document PiP 窗口。
 * 返回 false = 没打开（浏览器不支持，或用户没在给手势 / 窗口被拒）；调用方无需再处理弹窗。
 */
export async function popupWindow(url: string): Promise<boolean> {
  const pip = pipApi();
  if (!pip) return false;
  let pipWindow: Window;
  try {
    pipWindow = await pip.requestWindow({ width: 580, height: 680 });
  } catch (error) {
    // requestWindow 要求用户手势，且可能因窗口策略被拒。
    // 不 catch 的话是一条无人认领的 unhandled rejection，面板里什么迹象都没有。
    console.warn('[Ajax Tools] documentPictureInPicture.requestWindow failed:', error);
    return false;
  }
  const pipDoc = pipWindow.document;

  // PiP 窗口的 html/body 默认没有高度：iframe 的 height:100% 会退化成默认的 150px，
  // 于是里头的 dnr 页永远只有一条缝。必须先把根节点撑满，再让 iframe 吃掉整块高度。
  pipDoc.documentElement.style.setProperty('height', '100%');
  pipDoc.documentElement.style.setProperty('margin', '0');
  pipDoc.body.style.setProperty('margin', '0');
  pipDoc.body.style.setProperty('height', '100%');
  pipDoc.body.style.setProperty('overflow', 'hidden');

  const iframe = pipDoc.createElement('iframe');
  // 直接打开的 PiP 也是 iframe，用查询参数告诉 main.html "这是独立形态"
  iframe.src = /main\.html/.test(url) ? `${url}${url.includes('?') ? '&' : '?'}pip=1` : url;
  iframe.style.setProperty('display', 'block');
  iframe.style.setProperty('width', '100%');
  iframe.style.setProperty('height', '100%');
  iframe.style.setProperty('border', 'none');
  pipDoc.body.append(iframe);
  return true;
}
