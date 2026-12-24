import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings } from '../shared/types';

/**
 * The only thing AutoHive keeps outside the data folder: where the data folder is.
 * It lives either in the Windows user profile (%APPDATA%\AutoHive) or, for locked-down
 * PCs, in a file next to AutoHive.exe ("portable").
 */
export class SettingsStore {
  constructor(private profileDir: string, private exeDir: string) {}

  get profileFile(): string {
    return path.join(this.profileDir, 'settings.json');
  }
  get portableFile(): string {
    return path.join(this.exeDir, 'autohive-settings.json');
  }

  load(): AppSettings {
    for (const [file, rememberIn] of [
      [this.portableFile, 'portable'],
      [this.profileFile, 'profile']
    ] as const) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { dataDir: typeof raw.dataDir === 'string' ? raw.dataDir : null, rememberIn };
      } catch {
        /* not there or unreadable: try the next place */
      }
    }
    return { dataDir: null, rememberIn: 'profile' };
  }

  save(s: AppSettings): void {
    const target = s.rememberIn === 'portable' ? this.portableFile : this.profileFile;
    const other = s.rememberIn === 'portable' ? this.profileFile : this.portableFile;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ dataDir: s.dataDir }, null, 2));
    fs.renameSync(tmp, target);
    // Only one place may hold the pointer, so the portable file never shadows a stale one.
    try {
      fs.rmSync(other, { force: true });
    } catch {
      /* the other place may be read-only: harmless, since portable is read first */
    }
  }
}
