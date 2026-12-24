import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findInWorkspaceCache, findTfvcRoot } from '../src/main/inspect';
import { gitConfigFor } from '../src/main/gitenv';
import { parseMerged, assemble } from '../src/main/merge';

describe('recognising TFVC workspaces', () => {
  it("finds the folder in Visual Studio's workspace list (server or local workspace)", () => {
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'lad-'));
    const dir = path.join(local, 'Microsoft', 'Team Foundation', '8.0', 'Cache');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'VersionControl.config'),
      `<?xml version="1.0" encoding="utf-8"?>
<VersionControlServer><Servers>
  <ServerInfo uri="https://tfs.contoso.com/tfs/Contoso.Fleet5" repositoryGuid="x">
    <WorkspaceInfo name="SURYA-PC" ownerName="CONTOSO\\surya" computer="SURYA-PC" comment="">
      <MappedPaths><MappedPath path="D:\\Projects\\Fleet5" /><MappedPath path="D:\\Projects\\Fleet5\\Contoso.Fleet.Voyage" /></MappedPaths>
    </WorkspaceInfo>
  </ServerInfo>
  <ServerInfo uri="https://tfs.contoso.com/tfs/Contoso.Shipping" repositoryGuid="y">
    <WorkspaceInfo name="NG" ownerName="x" computer="x"><MappedPaths><MappedPath path="D:\\Projects\\PalNg" /></MappedPaths></WorkspaceInfo>
  </ServerInfo>
</Servers></VersionControlServer>`
    );
    const env = { LOCALAPPDATA: local };
    expect(findInWorkspaceCache('D:\\Projects\\Fleet5\\Contoso.Fleet.Voyage\\DEV_Feature_Office', env)).toEqual({
      collection: 'https://tfs.contoso.com/tfs/Contoso.Fleet5',
      workspace: 'SURYA-PC',
      mapped: 'd:\\projects\\fleet5\\contoso.fleet.voyage'
    });
    expect(findInWorkspaceCache('d:\\projects\\fleet5\\Contoso.PAL.TaskTrack\\DEV_Feature_Office\\', env)?.workspace).toBe('SURYA-PC');
    expect(findInWorkspaceCache('D:\\Projects\\Fleet55', env)).toBeNull(); // not a prefix by folder
    expect(findInWorkspaceCache('D:\\Other', env)).toBeNull();
  });

  it('finds a .tf metadata folder as well as $tf', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    fs.mkdirSync(path.join(ws, '.tf'));
    fs.mkdirSync(path.join(ws, 'a', 'b'), { recursive: true });
    expect(findTfvcRoot(path.join(ws, 'a', 'b'))).toBe(ws);
  });
});

describe('git sign-in', () => {
  it('uses the Windows sign-in for an on-premises server, and the token only for that server', () => {
    expect(gitConfigFor({ server: 'https://tfs.contoso.com/tfs/', auth: 'windows' })).toEqual([
      ['http.https://tfs.contoso.com/.emptyAuth', 'true'],
      ['http.https://tfs.contoso.com/.allowNTLMAuth', 'true']
    ]);
    const pat = gitConfigFor({ server: 'https://tfs.contoso.com/tfs/', auth: 'pat', pat: 'abc' });
    expect(pat[2]).toEqual(['http.https://tfs.contoso.com/.extraHeader', `Authorization: Basic ${Buffer.from(':abc').toString('base64')}`]);
    expect(gitConfigFor({ server: 'https://dev.azure.com/org/', auth: 'git' })).toEqual([]);
  });
});

describe('merge blocks', () => {
  it('reads conflict blocks with Windows line endings and puts the file together', () => {
    const m = 'a\r\n' + '<'.repeat(13) + ' team\r\nT\r\n' + '='.repeat(13) + '\r\nB\r\n' + '>'.repeat(13) + ' bees\r\nz\r\n';
    const segs = parseMerged(m);
    expect(segs).toEqual([{ kind: 'same', text: 'a\r\n' }, { kind: 'conflict', team: 'T\r\n', bees: 'B\r\n' }, { kind: 'same', text: 'z\r\n' }]);
    expect(assemble(segs, ['both'])).toBe('a\r\nT\r\nB\r\nz\r\n');
    expect(() => assemble(segs, [])).toThrow(/Choose/);
  });
});
