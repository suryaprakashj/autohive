import { contextBridge, ipcRenderer, webFrame } from 'electron';

// The screens get one object, window.hive, with exactly the actions the engine allows.
const call =
  (name: string) =>
  async (...args: unknown[]) => {
    const r = (await ipcRenderer.invoke(`hive:${name}`, ...args)) as { ok: boolean; value?: unknown; error?: string };
    if (!r.ok) throw new Error(r.error ?? 'Something went wrong.');
    return r.value;
  };

const names = [
  'getState', 'chooseFolder', 'checkFolder', 'setupDataFolder', 'moveDataFolder', 'setRememberIn', 'checkTools', 'testClaude',
  'azureConnect', 'azureCollections', 'azureProjects', 'azureRepos', 'inspectFolder', 'listBranches', 'myWorkItems', 'sendWorkItems', 'fetchWorkItem', 'savedQueries', 'cellChanges', 'fileDiff', 'undoFiles', 'storageReport', 'cleanup', 'saveProject', 'syncProject', 'syncInfo', 'conflictDetail', 'resolveConflict', 'removeProject', 'saveBee', 'deleteBee', 'exportBee',
  'newCell', 'saveLearned', 'saveProjectNotes', 'healthCheck', 'searchHistory', 'relatedTasks', 'shelve', 'allowMoreCost', 'improveRule', 'sendToCoder', 'checkGit', 'about', 'editors', 'openInEditor', 'checkoutAndRetry', 'projectInstructions', 'chat', 'setDepth', 'grantAccess', 'findProjectFolders', 'finishNoCode', 'setLimits', 'cellSteps', 'rulesFor', 'attachmentPreview', 'previewFile', 'taskReport', 'downloadReport', 'openMailDraft', 'pickUpNow', 'approve', 'answer', 'requestChanges', 'retry', 'takeOver', 'markMerged', 'cancel', 'readOutput', 'postComment', 'addAttachments', 'removeAttachment', 'openAttachment',
  'saveConfig', 'setPaused', 'emergencyStop', 'openExternal', 'openPath',
  'giveTo', 'editMessage', 'editImpact', 'redoStep', 'redoImpact', 'dismissRuleOffer', 'askAbout', 'checkinComment', 'standup', 'logErrors', 'configCompare', 'setAttachmentEnv', 'openAttachmentAt', 'copyRich', 'exportSetup', 'previewImport', 'importSetup', 'testSetup', 'saveSetupTest', 'removeCell', 'restoreCell', 'deleteCell', 'undoDelete', 'postpone', 'bringBack', 'useVersion', 'stopTask', 'mockupUrl', 'openMockup', 'saveMockupImage'
];

const api: Record<string, unknown> = Object.fromEntries(names.map((n) => [n, call(n)]));
// One IPC listener per channel; the screens' callbacks are kept in a set, so any number can
// subscribe and unsubscribe (several bridge listeners on one channel proved unreliable).
function channel(name: string) {
  const subs = new Set<(p: unknown) => void>();
  ipcRenderer.on(name, (_e, p) => {
    const copy = p === undefined ? undefined : JSON.parse(JSON.stringify(p));
    for (const cb of [...subs]) {
      try {
        cb(copy);
      } catch (e) {
        console.error('AutoHive listener failed', e);
      }
    }
  });
  return (cb: (p: unknown) => void) => {
    subs.add(cb);
    return () => {
      subs.delete(cb);
    };
  };
}
api.onChange = channel('hive:changed');
api.onMoveProgress = channel('hive:move');
api.onNavigate = channel('hive:navigate');

contextBridge.exposeInMainWorld('hive', api);

// Spelling for autocorrect: Windows' own checker, through Chromium.
contextBridge.exposeInMainWorld('hiveSpell', {
  misspelled: (word: string) => {
    try {
      return webFrame.isWordMisspelled(word);
    } catch {
      return false;
    }
  },
  suggestions: (word: string) => {
    try {
      return webFrame.getWordSuggestions(word);
    } catch {
      return [];
    }
  }
});
