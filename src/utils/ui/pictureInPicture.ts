/** 迁移自 main/utils/pictureInPicture.ts */
export async function popupWindow(url: string): Promise<void> {
  const pip = (window as unknown as {
    documentPictureInPicture?: { requestWindow: (o: object) => Promise<Window> };
  }).documentPictureInPicture;
  if (!pip) {
    alert('Your browser does not currently support documentPictureInPicture. Enable it at chrome://flags/#document-picture-in-picture-api.');
    return;
  }
  const pipWindow = await pip.requestWindow({ width: 580, height: 680 });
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
}
