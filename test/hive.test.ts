import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Hive } from '../src/main/hive';
import { SettingsStore } from '../src/main/settings';
import { normalizeProject } from '../src/shared/types';
import type { BeeRunner } from '../src/main/runner';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe('one server, many collections', () => {
  it('connects once and lets each project use its own collection', async () => {
    const urls: string[] = [];
    const fetchFn = async (url: string) => {
      urls.push(url);
      const u = new URL(url);
      const body = u.pathname.endsWith('/_apis/projectCollections')
        ? { value: [{ name: 'Contoso.Shipping' }, { name: 'Contoso.Fleet5' }] }
        : u.pathname.endsWith('/_apis/projects')
          ? { value: [{ name: u.pathname.includes('Fleet5') ? 'FLEET5.Core' : 'Shipping.Framework.Libraries' }] }
          : u.pathname.endsWith('/wiql')
            ? { workItems: [{ id: 7 }] }
            : u.pathname.endsWith('/_apis/wit/workitems')
              ? { value: [{ id: 7, fields: { 'System.Title': 'Fix vessel report', 'System.WorkItemType': 'Bug' } }] }
              : { value: [] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    };
    const hosts: string[] = [];
    const hive = new Hive({
      settings: new SettingsStore(tmp('prof-'), tmp('exe-')),
      runner: {} as BeeRunner,
      fetch: fetchFn,
      secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
      onChange: () => undefined,
      onMoveProgress: () => undefined,
      allowWindowsAuth: (h) => hosts.push(h),
      version: 'test'
    });
    await hive.setupDataFolder(path.join(tmp('data-'), 'Hive'), 'profile');
    hive.queen.stopTimer();

    // Pasting one collection's link connects to the whole server.
    const r = await hive.azureConnect('https://tfs.contoso.com/tfs/Contoso.Shipping', 'windows');
    expect(r.ok).toBe(true);
    expect(r.collections).toEqual(['https://tfs.contoso.com/tfs/Contoso.Fleet5', 'https://tfs.contoso.com/tfs/Contoso.Shipping']);
    expect(hive.getState().config.azureOrg).toBe('https://tfs.contoso.com/tfs');
    expect(hosts).toContain('tfs.contoso.com');

    expect(await hive.azureProjects('https://tfs.contoso.com/tfs/Contoso.Fleet5')).toEqual(['FLEET5.Core']);
    expect(await hive.azureProjects('https://tfs.contoso.com/tfs/Contoso.Shipping')).toEqual(['Shipping.Framework.Libraries']);

    // The loop reads each project's own collection.
    const store = (hive as unknown as { store: import('../src/main/db').Store }).store;
    store.saveProject(normalizeProject({
      id: 'fleet5', pickUpMode: 'tag', name: 'PAL 5', repoPath: '/x', defaultBranch: 'main', azureCollection: 'https://tfs.contoso.com/tfs/Contoso.Fleet5', azureProject: 'FLEET5.Core',
      azureRepo: 'core', azureRepoId: 'r', tag: 'autohive', pickUpTypes: [], protectedPaths: [], enabled: true,
      profile: { kinds: [], build: [], test: [], lint: [], needs: [] }
    }));
    expect(await hive.queen.pickUp()).toBe(1);
    expect(urls.some((u) => u.startsWith('https://tfs.contoso.com/tfs/Contoso.Fleet5/FLEET5.Core/_apis/wit/wiql'))).toBe(true);
    expect(store.cells()[0].title).toBe('Fix vessel report');
    hive.shutdown();
  });
});
