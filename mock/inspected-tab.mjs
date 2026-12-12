export async function inspectedTab(context, worker, url) {
  const page = await context.newPage();
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Inspected page</title>' }),
  );
  await page.goto(url);
  await page.locator('.ajax-interceptor-container').waitFor();
  const tabId = await worker.evaluate(
    async (pageUrl) => (await chrome.tabs.query({})).find((tab) => tab.url === pageUrl)?.id,
    url,
  );
  if (tabId === undefined) throw new Error('Missing inspected tab');
  return { page, tabId };
}
