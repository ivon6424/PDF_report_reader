import { buildLink } from './link.js';

const MENU_ID = 'send-current-page-to-reader';

async function deliver(tab) {
  const url = tab?.url || '';
  if (!/^https?:\/\//i.test(url)) return;
  let link;
  try { link = buildLink(url); } catch { return; }
  // 外部协议交给 Windows 注册的 shiyue handler，阅读器负责后续正文提取和导入。
  await chrome.tabs.create({ url: link });
}

chrome.action.onClicked.addListener(tab => { void deliver(tab); });

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: MENU_ID, title: '送入拾页阅读器', contexts: ['page'] });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) void deliver(tab);
});
