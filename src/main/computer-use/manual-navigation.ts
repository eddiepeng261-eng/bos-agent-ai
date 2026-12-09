import type { WebContentsView } from "electron";

export type ManualNavigation = {
  pendingNavigation?: { url: string };
  lastManualNavigation?: { url: string; landedUrl: string };
};

type NavigablePage = ManualNavigation & {
  view: WebContentsView;
  closed: boolean;
};

export function findOpenBrowserPage<Page extends NavigablePage & { sessionId: string }>(
  pages: Iterable<Page>,
  sessionId: string,
  url: string,
): Page | undefined {
  for (const page of pages) {
    if (page.closed || page.sessionId !== sessionId) continue;
    if (page.pendingNavigation) {
      if (page.pendingNavigation.url === url) return page;
      continue;
    }
    const currentUrl = page.view.webContents.getURL();
    const previous = page.lastManualNavigation;
    if (currentUrl === url || (previous?.url === url && previous.landedUrl === currentUrl))
      return page;
  }
}

export async function loadManualPage(
  page: NavigablePage,
  navigation: { url: string },
  publish?: () => void,
): Promise<void> {
  if (page.pendingNavigation !== navigation) {
    page.pendingNavigation = navigation;
    publish?.();
  }
  try {
    const contents = page.view.webContents;
    await contents.loadURL(navigation.url);
    if (!page.closed && page.pendingNavigation === navigation)
      page.lastManualNavigation = { url: navigation.url, landedUrl: contents.getURL() };
  } finally {
    if (!page.closed && page.pendingNavigation === navigation) {
      page.pendingNavigation = undefined;
      publish?.();
    }
  }
}
