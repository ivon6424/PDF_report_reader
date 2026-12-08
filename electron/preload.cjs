const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');
const methods = ['bootstrap', 'list', 'open', 'importFile', 'importUrl', 'save', 'translate', 'retryTranslation', 'exportMarkdown', 'exportPdf', 'copyContent', 'backup', 'restoreBackup', 'versions', 'restoreVersion', 'revealData', 'aiSettings', 'saveAiSettings', 'testAi', 'cancelAi', 'organize', 'savePreferences','cleanupPreview','applyCleanup','restoreAuxiliary','archiveSelection','chat','applyChatEdits','undoChatEdits','clearChat','acceptTranslation','acceptAllTranslations','translationReviews','notionSettings','saveNotionSettings','testNotion','openNotionPage','publishNotion','deleteNotionPublish','windowMaximized','libraryFolders','libraryTags','purgeTrash','documentInfo','scanDuplicates','libraryStats','deleteDocuments'];
const api = Object.fromEntries(methods.map(name => [name, (...args) => ipcRenderer.invoke(`reader:${name}`, ...args)]));
for (const name of ['moveDocument', 'renameDocument', 'deleteDocument', 'listTrash', 'restoreDocument']) api[name] = (...args) => ipcRenderer.invoke(`reader:${name}`, ...args);
api.chatContext = (...args) => ipcRenderer.invoke('reader:chatContext', ...args);
api.lineMergePreview = (...args) => ipcRenderer.invoke('reader:lineMergePreview', ...args);
api.applyLineMerge = (...args) => ipcRenderer.invoke('reader:applyLineMerge', ...args);
api.organizeSelection = (...args) => ipcRenderer.invoke('reader:organizeSelection', ...args);
api.rebuildReading = (...args) => ipcRenderer.invoke('reader:rebuildReading', ...args);
api.adoptDecision = (...args) => ipcRenderer.invoke('reader:adoptDecision', ...args);
api.undoDecision = (...args) => ipcRenderer.invoke('reader:undoDecision', ...args);
api.testVision = (...args) => ipcRenderer.invoke('reader:testVision', ...args);
api.cancelTask = token => ipcRenderer.invoke('reader:cancelTask', token);
// Dropped files expose no path in modern Electron; the preload resolves it.
api.pathForFile = file => webUtils.getPathForFile(file);
// An external launch (dashboard link or command-line path) is held in the main
// process until the renderer asks for it.
api.takeExternal = () => ipcRenderer.invoke('reader:takeExternal');
api.onExternalOpen = callback => {
  const handler = () => callback();
  ipcRenderer.on('reader:externalOpen', handler);
  return () => ipcRenderer.removeListener('reader:externalOpen', handler);
};
// Page zoom lives in the renderer, so it needs no IPC channel and no main
// process state: the frame owns its own zoom factor and drops it on reload.
api.setZoom = factor => {
  const value = Math.round(Math.min(2, Math.max(0.7, Number(factor) || 1)) * 100) / 100;
  webFrame.setZoomFactor(value);
  return webFrame.getZoomFactor();
};
api.onProgress = callback => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on('reader:progress', handler);
  return () => ipcRenderer.removeListener('reader:progress', handler);
};
api.onNotionProgress = callback => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on('reader:notionProgress', handler);
  return () => ipcRenderer.removeListener('reader:notionProgress', handler);
};
contextBridge.exposeInMainWorld('reader', api);
