import { noteResume, noteSuspend } from './runner';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, Notification, powerMonitor, protocol, safeStorage, session, shell, type MenuItemConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { HiveApi } from '../shared/types';
import type { FetchFn } from './azure';
import { Hive } from './hive';
import { ClaudeRunner } from './runner';
import { SettingsStore } from './settings';
import { openInEditor as openEditorAt } from './editors';

// A portable .exe runs from a temporary folder; electron-builder tells us where the real .exe is.
const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);

let win: BrowserWindow | null = null;
let changeTimer: NodeJS.Timeout | null = null;

/** Tell the screens something changed, at most every 300 ms. */
function notifyChange(): void {
  if (changeTimer) return;
  changeTimer = setTimeout(() => {
    changeTimer = null;
    win?.webContents.send('hive:changed');
    desktopNotices();
  }, 300);
}

/** Last known status of each task, to notice when one starts needing you. */
const seen = new Map<string, string>();
let noticesReady = false;
const NEEDS: Record<string, string> = {
  approval: 'The plan is ready for your OK.',
  question: 'The bee has a question for you.',
  escalated: 'The bees need your help to go on.',
  honey: 'The changes are ready for your review.'
};

/** The id Windows groups notifications under. The Start Menu shortcut carries it, so Windows shows "AutoHive". */
const APP_ID = 'AutoHive';

/**
 * Windows shows an app's name and icon in its notifications only when a Start Menu shortcut carries
 * the app's id. A portable .exe has none, so AutoHive makes one for this Windows user (no admin
 * rights needed) and points it at the real .exe again if the .exe was moved.
 */
function startMenuShortcut(): void {
  if (process.platform !== 'win32' || process.env.AUTOHIVE_DEV_URL) return;
  try {
    const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const link = path.join(dir, 'AutoHive.lnk');
    let current: Electron.ShortcutDetails | null = null;
    try {
      current = fs.existsSync(link) ? shell.readShortcutLink(link) : null;
    } catch {
      current = null;
    }
    if (current && current.target === target && current.appUserModelId === APP_ID) return;
    fs.mkdirSync(dir, { recursive: true });
    shell.writeShortcutLink(link, current ? 'replace' : 'create', {
      target,
      cwd: path.dirname(target),
      appUserModelId: APP_ID,
      icon: target,
      iconIndex: 0,
      description: 'AutoHive: bees that work on your projects'
    });
  } catch {
    // Without the shortcut, notifications still work; Windows then shows the id, which is "AutoHive" too.
  }
}

// Bees' UI sketches are shown from their own address, with no network and nothing else of the app.
protocol.registerSchemesAsPrivileged([{ scheme: 'hive-mockup', privileges: { standard: true, secure: true, supportFetchAPI: false } }]);
const SKETCH_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors file: http://localhost:5173";

function serveSketches(): void {
  protocol.handle('hive-mockup', (req) => {
    try {
      const u = new URL(req.url);
      const [cellId, file] = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const dataDir = hive.getState().settings.dataDir;
      if (!dataDir || !cellId || !file || !/^[\w-]+$/.test(cellId) || !/^[\w.-]+\.html$/.test(file)) return new Response('Not found', { status: 404 });
      const full = path.join(dataDir, 'cells', cellId, 'mockups', file);
      if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
      return new Response(fs.readFileSync(full), { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SKETCH_CSP, 'x-content-type-options': 'nosniff' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/** A sketch as a PNG: drawn in a hidden window that can reach nothing but the file itself. */
async function captureSketch(file: string): Promise<Buffer> {
  const part = session.fromPartition('hive-sketch-capture');
  part.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|devtools):/.test(d.url) }));
  const w = new BrowserWindow({ show: false, width: 1280, height: 860, webPreferences: { session: part, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true } });
  try {
    await w.loadFile(file);
    await new Promise((r) => setTimeout(r, 400));
    const h = await w.webContents.executeJavaScript('Math.min(4000, Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))').catch(() => 860);
    if (Number(h) > 860) {
      w.setContentSize(1280, Number(h));
      await new Promise((r) => setTimeout(r, 200));
    }
    return (await w.webContents.capturePage()).toPNG();
  } finally {
    w.destroy();
  }
}

/** A Windows notification when a task starts needing you. Click it to open that task in the Inbox. */
function desktopNotices(): void {
  let state;
  try {
    state = hive.getState();
  } catch {
    return;
  }
  const on = state.config?.notify !== false && Notification.isSupported();
  for (const c of state.cells ?? []) {
    const before = seen.get(c.id);
    const now = `${c.status}${c.later ? ':later' : ''}${c.deleteAt || c.hidden ? ':gone' : ''}`;
    seen.set(c.id, now);
    // The first look only learns the current statuses: no flood of notices at start-up.
    if (!noticesReady || !on || before === now || !NEEDS[c.status] || c.later || c.deleteAt) continue;
    const back = before === `${c.status}:later`;
    const body = back ? `Back from later: ${noticeText(c)}` : noticeText(c);
    const title = `${c.workItemId ? '#' + c.workItemId + ' ' : ''}${c.title.charAt(0).toUpperCase()}${c.title.slice(1)}`;
    const n = new Notification({ title: title.slice(0, 120), body, silent: false });
    n.on('click', () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('hive:navigate', { page: 'inbox', cellId: c.id });
    });
    n.show();
  }
  noticesReady = true;
}

/** What a notification says, in plain words. */
function noticeText(c: { status: string; thread?: { text: string }[]; approvalKind?: string; pendingAccess?: unknown[]; stop?: { why: string } }): string {
  const last = (c.thread ?? []).at(-1)?.text ?? '';
  if (c.status === 'escalated' && c.stop?.why) return `${c.stop.why}.`.replace(/\.\.$/, '.');
  if (c.status === 'question' && (c.pendingAccess ?? []).length) return 'A bee asks to read another project.';
  if (c.status === 'question' && last.includes('```autohive-checks')) return 'There are checks for you to run.';
  if (c.status === 'approval' && c.approvalKind === 'rootcause') return 'Root cause found. Choose what to do next.';
  if (c.status === 'approval' && c.approvalKind === 'quickfix') return 'Cause found, with the fix. Click Fix it to go on.';
  return NEEDS[c.status];
}

// Electron's network stack uses the Windows proxy settings, which office networks often need.
const electronFetch: FetchFn = async (url, init) => {
  const res = await net.fetch(url, { method: init?.method, headers: init?.headers, body: init?.body, credentials: 'include' });
  return { ok: res.ok, status: res.status, text: () => res.text(), arrayBuffer: () => res.arrayBuffer() };
};

const hive = new Hive({
  settings: new SettingsStore(app.getPath('userData'), exeDir),
  runner: new ClaudeRunner(),
  fetch: electronFetch,
  secrets: {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t).toString('base64'),
    decrypt: (e) => (e ? safeStorage.decryptString(Buffer.from(e, 'base64')) : '')
  },
  onChange: notifyChange,
  onMoveProgress: (p) => win?.webContents.send('hive:move', p),
  // Azure DevOps Server on the company network usually signs in with the Windows login.
  allowWindowsAuth: (host) => {
    if (app.isReady()) session.defaultSession.allowNTLMCredentialsForDomains(host);
  },
  version: app.getVersion(),
  appPath: app.getAppPath(),
  openPath: (p: string) => shell.openPath(p),
  notify: (title: string, body: string) => {
    if (Notification.isSupported()) new Notification({ title, body, silent: false }).show();
  }
});

type Handlers = { [K in keyof HiveApi as K extends 'onChange' | 'onMoveProgress' | 'onNavigate' ? never : K]: (...args: Parameters<HiveApi[K]>) => unknown };

const handlers: Handlers = {
  getState: () => hive.getState(),
  chooseFolder: async (title) => {
    const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },
  checkFolder: (p, forUse) => import('./folder').then((m) => m.checkFolder(p, forUse)),
  setupDataFolder: (p, where) => hive.setupDataFolder(p, where),
  moveDataFolder: (to, mode, keepOld) => hive.moveDataFolder(to, mode, keepOld),
  setRememberIn: (w) => hive.setRememberIn(w),
  checkTools: (names) => hive.checkTools(names),
  testClaude: () => hive.testClaude(),
  azureConnect: (org, auth, pat) => hive.azureConnect(org, auth, pat),
  azureCollections: () => hive.azureCollections(),
  azureProjects: (c) => hive.azureProjects(c),
  azureRepos: (c, p) => hive.azureRepos(c, p),
  inspectFolder: (p) => hive.inspectFolder(p),
  listBranches: (p) => hive.listBranches(p),
  myWorkItems: (id) => hive.myWorkItems(id),
  sendWorkItems: (id, ids, opts) => hive.sendWorkItems(id, ids, opts),
  fetchWorkItem: (id, wi) => hive.fetchWorkItem(id, wi),
  savedQueries: (id) => hive.savedQueries(id),
  cellChanges: (id) => hive.cellChanges(id),
  fileDiff: (id, f) => hive.fileDiff(id, f),
  undoFiles: (id, f) => hive.undoFiles(id, f),
  storageReport: () => hive.storageReport(),
  cleanup: (o) => hive.cleanup(o),
  saveProject: (p) => hive.saveProject(p),
  syncProject: (id, policy) => hive.syncProject(id, policy),
  syncInfo: (id) => hive.syncInfo(id),
  conflictDetail: (id, f) => hive.conflictDetail(id, f),
  resolveConflict: (id, f, pick) => hive.resolveConflict(id, f, pick),
  removeProject: (id) => hive.removeProject(id),
  saveBee: (b) => hive.saveBee(b),
  deleteBee: (id) => hive.deleteBee(id),
  exportBee: async (id) => {
    const md = hive.beeMarkdown(id);
    if (!md) return null;
    const r = await dialog.showSaveDialog(win!, { title: 'Export bee as a Claude Code agent file', defaultPath: md.name, filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, md.text);
    return r.filePath;
  },
  newCell: (projectId, title, description, wi, opts) => hive.newCell(projectId, title, description, wi, opts),
  finishNoCode: (id, note) => hive.finishNoCode(id, note),
  setLimits: (id, limits) => hive.setLimits(id, limits),
  cellSteps: (id) => hive.cellSteps(id),
  rulesFor: (projectId) => hive.rulesFor(projectId),
  saveLearned: (id, keep) => hive.saveLearned(id, keep),
  saveProjectNotes: (id, notes) => hive.saveProjectNotes(id, notes),
  healthCheck: (full) => hive.healthCheck(full),
  searchHistory: (q) => hive.searchHistory(q),
  relatedTasks: async (id) => hive.relatedTasks(id),
  shelve: (id, name, comment) => hive.shelve(id, name, comment),
  allowMoreCost: async (id) => hive.allowMoreCost(id),
  improveRule: (t) => hive.improveRule(t),
  sendToCoder: async (id, t) => hive.sendToCoder(id, t),
  checkGit: () => hive.checkGit(),
  about: () => hive.about(),
  editors: async () => hive.editors(),
  openInEditor: (id, f, l, w) => hive.openInEditor(id, f, l, w),
  checkoutAndRetry: (id) => hive.checkoutAndRetry(id),
  projectInstructions: async (id) => hive.projectInstructions(id),
  chat: async (id, t, files) => hive.chat(id, t, files ?? []),
  setDepth: async (id, d) => hive.setDepth(id, d),
  grantAccess: async (id, r, a, p, n) => hive.grantAccess(id, r, a, p, n),
  findProjectFolders: async (n) => hive.findProjectFolders(n),
  attachmentPreview: (id, file) => hive.attachmentPreview(id, file),
  previewFile: (name, data) => hive.previewFile(name, Buffer.from(data)),
  taskReport: (id, again) => hive.taskReport(id, again),
  downloadReport: async (id, includeCost) => {
    const { html, fileName } = await hive.reportHtml(id, includeCost);
    const r = await dialog.showSaveDialog(win!, { title: 'Save the task summary', defaultPath: fileName, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    // Printed offline in a hidden window: nothing leaves the PC.
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    try {
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
      fs.writeFileSync(r.filePath, pdf);
    } finally {
      w.destroy();
    }
    return r.filePath;
  },
  openMailDraft: async (subject, body) => {
    // Opens a new email in the default mail app (Outlook) with no To: you choose who gets it and press Send.
    await shell.openExternal(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.slice(0, 1800))}`);
  },
  pickUpNow: () => hive.queen.pickUp(),
  approve: (id, note, choice) => hive.queen.approve(id, note, choice),
  answer: (id, t, files) => hive.queen.answer(id, t, files),
  requestChanges: (id, t) => hive.queen.requestChanges(id, t),
  retry: (id, h) => hive.queen.retry(id, h),
  takeOver: (id) => hive.queen.takeOver(id),
  markMerged: (id) => hive.queen.markMerged(id),
  cancel: (id) => hive.queen.cancel(id),
  readOutput: (id, name) => hive.readOutput(id, name),
  postComment: (id, text) => hive.queen.postComment(id, text),
  addAttachments: (id, files) => hive.addAttachments(id, files.map((f) => ({ name: f.name, data: Buffer.from(f.data) })), 'you'),
  removeAttachment: (id, file) => hive.removeAttachment(id, file),
  openAttachment: async (id, file) => {
    await shell.openPath(hive.attachmentPath(id, file));
  },
  giveTo: async (id, bee, note) => hive.giveTo(id, bee, note),
  editMessage: (id, m, t) => hive.editMessage(id, m, t),
  editImpact: (id, m) => hive.editImpact(id, m),
  redoStep: (id, bee, note) => hive.redoStep(id, bee, note),
  redoImpact: (id, bee) => hive.redoImpact(id, bee),
  dismissRuleOffer: async (id) => hive.dismissRuleOffer(id),
  askAbout: async (id, q, about) => hive.askAbout(id, q, about),
  checkinComment: (id) => hive.checkinComment(id),
  standup: async () => hive.standup(),
  logErrors: (id, f) => hive.logErrors(id, f),
  configCompare: (id) => hive.configCompare(id),
  setAttachmentEnv: (id, f, env) => hive.setAttachmentEnv(id, f, env),
  openAttachmentAt: async (id, f, line) => {
    const { full, code } = hive.attachmentAt(id, f);
    if (code) openEditorAt('code', code, full, line);
    else await shell.openPath(full);
  },
  copyRich: async (html, text) => {
    clipboard.write({ html, text });
  },
  exportSetup: async () => {
    const b = hive.setupBackup();
    const r = await dialog.showSaveDialog(win!, { title: 'Back up my setup', defaultPath: b.name, filters: [{ name: 'AutoHive setup', extensions: ['autohive'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, b.text);
    return r.filePath;
  },
  previewImport: async () => {
    // AUTOHIVE_TEST_IMPORT: a file to import without the Open dialog (for checking the screens).
    if (process.env.AUTOHIVE_TEST_IMPORT) return hive.setupPreview(process.env.AUTOHIVE_TEST_IMPORT);
    const r = await dialog.showOpenDialog(win!, { title: 'Restore or import a setup', properties: ['openFile'], filters: [{ name: 'AutoHive setup', extensions: ['autohive', 'json'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return hive.setupPreview(r.filePaths[0]);
  },
  importSetup: async (file, choices) => {
    const said = hive.importSetup(file, choices);
    applySpelling();
    return said;
  },
  removeCell: (id) => hive.removeCell(id),
  restoreCell: async (id) => hive.restoreCell(id),
  deleteCell: (id, branch) => hive.deleteCell(id, branch),
  undoDelete: async (id) => hive.undoDelete(id),
  postpone: (id, until, note, finish) => hive.postpone(id, until, note, finish),
  bringBack: async (id) => hive.bringBack(id),
  useVersion: async (id, runId) => hive.useVersion(id, runId),
  stopTask: (id) => hive.stopTask(id),
  mockupUrl: async (id, run, i) => {
    const f = hive.mockupFile(id, run, i);
    return `hive-mockup://sketch/${encodeURIComponent(id)}/${encodeURIComponent(path.basename(f))}`;
  },
  openMockup: async (id, run, i) => {
    await shell.openPath(hive.mockupFile(id, run, i));
  },
  saveMockupImage: async (id, run, i) => {
    const file = hive.mockupFile(id, run, i);
    const png = await captureSketch(file);
    const r = await dialog.showSaveDialog(win!, { title: 'Save the sketch as a picture', defaultPath: path.basename(file).replace(/\.html$/, '.png'), filters: [{ name: 'PNG picture', extensions: ['png'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, png);
    return r.filePath;
  },
  testSetup: (key) => hive.testSetup(key),
  saveSetupTest: async (items) => hive.saveSetupTest(items),
  saveConfig: (c) => {
    hive.saveConfig(c);
    if (c.typing) applySpelling();
  },
  setPaused: (p) => hive.setPaused(p),
  emergencyStop: () => hive.queen.emergencyStop(),
  openExternal: async (url) => {
    if (/^https:\/\//.test(url)) await shell.openExternal(url);
  },
  openPath: async (p) => {
    await shell.openPath(p);
  }
};

for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(`hive:${name}`, async (_e, ...args: unknown[]) => {
    try {
      return { ok: true, value: await (fn as (...a: unknown[]) => unknown)(...args) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
}

/** One notification when you start work: what happened since you last looked (Semi/Full auto). */
function morning(): void {
  try {
    const m = hive.morningSummary();
    if (!m || !Notification.isSupported()) return;
    const n = new Notification({ title: m.title, body: m.body, silent: false });
    n.on('click', () => {
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        win.webContents.send('hive:navigate', { page: 'inbox' });
      }
    });
    n.show();
    hive.seen();
  } catch {
    /* a summary is a help, never a reason to fail */
  }
}

/** Spelling: Windows' own checker (nothing to download); your words go into its dictionary. */
let knownWords = new Set<string>();
function applySpelling(): void {
  try {
    const t = hive.typing();
    const ses = session.defaultSession;
    ses.setSpellCheckerEnabled(t.underline || t.autocorrect);
    if (process.platform !== 'darwin') ses.setSpellCheckerLanguages(['en-US']);
    const now = new Set(t.words);
    for (const w of now) if (!knownWords.has(w)) ses.addWordToSpellCheckerDictionary(w);
    for (const w of knownWords) if (!now.has(w)) ses.removeWordFromSpellCheckerDictionary(w);
    knownWords = now;
  } catch {
    /* spelling is a help, never a reason to fail */
  }
}

/** Right-click: spelling suggestions and Add to dictionary, then Cut / Copy / Paste / Select all. */
function contextMenu(w: BrowserWindow): void {
  w.webContents.on('context-menu', (_e, p) => {
    const items: MenuItemConstructorOptions[] = [];
    if (p.misspelledWord) {
      for (const sug of p.dictionarySuggestions.slice(0, 5)) items.push({ label: sug, click: () => w.webContents.replaceMisspelling(sug) });
      if (!p.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push({ label: 'Add to dictionary', click: () => (hive.addWord(p.misspelledWord), applySpelling()) }, { type: 'separator' });
    }
    if (p.isEditable)
      items.push(
        { role: 'cut', label: 'Cut', enabled: p.editFlags.canCut },
        { role: 'copy', label: 'Copy', enabled: p.editFlags.canCopy },
        { role: 'paste', label: 'Paste', enabled: p.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: 'Select all' }
      );
    else if (p.selectionText.trim()) items.push({ role: 'copy', label: 'Copy' });
    if (p.linkURL && /^https?:/.test(p.linkURL)) items.push({ label: 'Copy link', click: () => clipboard.writeText(p.linkURL) });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    title: 'AutoHive',
    backgroundColor: '#1A1814',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true }
  });
  contextMenu(win);
  applySpelling();
  // When you last looked: the morning summary tells what happened since.
  win.on('blur', () => hive.seen());
  win.on('focus', () => {
    morning();
    hive.seen();
  });
  // Links open in the normal browser, never inside AutoHive.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const dev = process.env.AUTOHIVE_DEV_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  // Windows shows notifications only for apps with an id.
  if (process.platform === 'win32') {
    app.setAppUserModelId(APP_ID);
    startMenuShortcut();
  }
  app.whenReady().then(async () => {
    serveSketches();
    await hive.init().catch((e) => dialog.showErrorBox('AutoHive could not open its data', (e as Error).message));
    createWindow();
    // Sleep and wake: time asleep does not count towards a bee's time limit; work broken by sleep carries on.
    powerMonitor.on('suspend', () => noteSuspend());
    powerMonitor.on('resume', () => {
      noteResume();
      hive.onWake();
      setTimeout(morning, 5000);
    });
    powerMonitor.on('unlock-screen', () => setTimeout(morning, 3000));
    setTimeout(morning, 8000);
  });
  app.on('window-all-closed', () => {
    hive.shutdown();
    app.quit();
  });
}
