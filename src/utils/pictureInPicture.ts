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
  const iframe = pipWindow.document.createElement('iframe');
  iframe.src = url;
  iframe.style.setProperty('width', '100%');
  iframe.style.setProperty('height', '100%');
  iframe.style.setProperty('border', 'none');
  pipWindow.document.body.style.setProperty('margin', '0');
  pipWindow.document.body.append(iframe);
}
