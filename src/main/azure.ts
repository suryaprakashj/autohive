import { run, stripHtml } from './util';

export type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}>;

export interface WorkItem {
  id: number;
  title: string;
  type: string;
  state: string;
  description: string;
  url: string;
}

/** REST API versions to try, newest first. Older Azure DevOps Server (TFS) versions only know the older ones. */
const API_VERSIONS = ['7.1', '7.0', '6.0', '5.1', '5.0'];

/**
 * The organisation (cloud) or collection (Azure DevOps Server, formerly TFS) address. Accepts
 * "yourorg", "https://dev.azure.com/yourorg/Project", "https://yourorg.visualstudio.com",
 * "https://tfs.company.com/tfs/Collection/Project" or "https://server/Collection".
 */
export function orgUrl(org: string): string {
  const o = org.trim().replace(/\/+$/, '');
  if (!o) throw new Error('Enter your Azure DevOps organisation or collection address.');
  const vs = o.match(/^https?:\/\/([^.]+)\.visualstudio\.com/i);
  if (vs) return `https://dev.azure.com/${vs[1]}`;
  if (!/^https?:\/\//i.test(o)) return `https://dev.azure.com/${o}`;
  const u = new URL(o);
  const segs = u.pathname.split('/').filter(Boolean);
  if (/^dev\.azure\.com$/i.test(u.host)) return `https://dev.azure.com/${segs[0] ?? ''}`;
  // Azure DevOps Server: keep the scheme the server uses, and the path up to the collection.
  const keep = segs[0]?.toLowerCase() === 'tfs' ? 2 : 1;
  return `${u.protocol}//${u.host}/${segs.slice(0, keep).join('/')}`.replace(/\/$/, '');
}

/**
 * The address to connect to once. Cloud: the organisation. Azure DevOps Server: the server
 * (e.g. https://tfs.company.com/tfs), which holds many collections; a pasted collection or
 * project address is cut back to the server.
 */
export function serverUrl(addr: string): string {
  const c = orgUrl(addr);
  if (/^https:\/\/dev\.azure\.com\//i.test(c)) return c;
  const u = new URL(c);
  const segs = u.pathname.split('/').filter(Boolean);
  return `${u.protocol}//${u.host}${segs[0]?.toLowerCase() === 'tfs' ? '/tfs' : ''}`;
}

export const isCloud = (org: string) => /^https:\/\/dev\.azure\.com\//i.test(orgUrl(org));

/** Ask Git Credential Manager for the login git already uses for Azure DevOps. */
export async function gitCredentialHeader(org: string): Promise<string> {
  const url = new URL(orgUrl(org));
  const input = `protocol=${url.protocol.replace(':', '')}\nhost=${url.host}\npath=${url.pathname.replace(/^\//, '')}\n\n`;
  const r = await run('git', ['credential', 'fill'], { input, timeoutMs: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const fields = Object.fromEntries(
    r.stdout
      .split(/\r?\n/)
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
  );
  if (r.code !== 0 || !fields.password) {
    throw new Error('Git has no saved login for this Azure DevOps address. Pull once in Git so it signs you in, or choose your Windows login or a personal access token.');
  }
  return 'Basic ' + Buffer.from(`${fields.username ?? ''}:${fields.password}`).toString('base64');
}

export const patHeader = (pat: string) => 'Basic ' + Buffer.from(`:${pat}`).toString('base64');

/**
 * Azure Boards, Repos and Pipelines through the REST API. Only the Queen calls this;
 * bees never talk to Azure DevOps directly.
 */
export class Azure {
  private version: string | null = null;

  /** auth returns the Authorization header, or '' to let Windows sign in (Azure DevOps Server on the network). */
  constructor(private org: string, private auth: () => Promise<string>, private fetchFn: FetchFn) {}

  private async call<T>(path: string, method = 'GET', body?: unknown, contentType = 'application/json'): Promise<T> {
    const versions = this.version ? [this.version] : API_VERSIONS;
    let lastErr: Error | null = null;
    for (const v of versions) {
      try {
        const out = await this.callVersion<T>(path, method, body, contentType, v);
        this.version = v;
        return out;
      } catch (e) {
        lastErr = e as Error;
        // Only an "unsupported API version" answer moves on to an older version.
        if (!/out of range|VssVersionOutOfRange|api-version|not supported/i.test(lastErr.message) || this.version) throw lastErr;
      }
    }
    throw lastErr ?? new Error('Azure DevOps did not answer.');
  }

  private async callVersion<T>(path: string, method: string, body: unknown, contentType: string, version: string): Promise<T> {
    const url = `${orgUrl(this.org)}/${path}${path.includes('?') ? '&' : '?'}api-version=${version}`;
    const authHeader = await this.auth();
    const headers: Record<string, string> = { 'Content-Type': contentType, Accept: 'application/json' };
    if (authHeader) headers.Authorization = authHeader;
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.fetchFn(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      const host = new URL(url).host;
      throw new Error(`Could not reach ${host}. Check that you are on the office network or VPN, and that the address is right. (${(e as Error).message})`);
    }
    const text = await res.text();
    if (res.status === 401) throw new Error('Azure DevOps did not accept the login (401). Check the address and the sign-in method.');
    if (res.status === 203 || (res.ok && /<html/i.test(text.slice(0, 200)))) throw new Error('Azure DevOps sent a sign-in page instead of data. Check the address and the sign-in method.');
    if (!res.ok) {
      let msg = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      try {
        msg = JSON.parse(text).message ?? msg;
      } catch {
        /* not JSON */
      }
      throw new Error(`Azure DevOps answered ${res.status}: ${msg}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** Azure DevOps Server: the collections on the server this client points at. */
  async collections(): Promise<string[]> {
    const r = await this.call<{ value: { name: string }[] }>('_apis/projectCollections?$top=200');
    return r.value.map((c) => c.name).sort((a, b) => a.localeCompare(b));
  }

  async projects(): Promise<string[]> {
    const r = await this.call<{ value: { name: string }[] }>('_apis/projects?$top=500');
    return r.value.map((p) => p.name).sort();
  }

  async repos(project: string): Promise<{ id: string; name: string; defaultBranch: string }[]> {
    const r = await this.call<{ value: { id: string; name: string; defaultBranch?: string }[] }>(`${encodeURIComponent(project)}/_apis/git/repositories`);
    return r.value.map((x) => ({ id: x.id, name: x.name, defaultBranch: (x.defaultBranch ?? 'refs/heads/main').replace('refs/heads/', '') })).sort((a, b) => a.name.localeCompare(b.name));
  }

  private async wiql(project: string, where: string, types: string[], top = 50): Promise<number[]> {
    const esc = (s: string) => s.replace(/'/g, "''");
    const typeFilter = types.length ? ` AND [System.WorkItemType] IN (${types.map((t) => `'${esc(t)}'`).join(', ')})` : '';
    const query =
      `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${esc(project)}' AND ${where}` +
      ` AND [System.State] NOT IN ('Closed', 'Done', 'Removed', 'Resolved')${typeFilter} ORDER BY [System.ChangedDate] DESC`;
    const r = await this.call<{ workItems: { id: number }[] }>(`${encodeURIComponent(project)}/_apis/wit/wiql?$top=${top}`, 'POST', { query });
    return r.workItems.map((w) => w.id).slice(0, top);
  }

  /** Open work items in the project that carry the tag. */
  async taggedWorkItems(project: string, tag: string, types: string[]): Promise<WorkItem[]> {
    const ids = await this.wiql(project, `[System.Tags] CONTAINS '${tag.replace(/'/g, "''")}'`, types);
    return ids.length ? this.workItems(ids) : [];
  }

  /** Open work items assigned to the signed-in person. */
  async myWorkItems(project: string, types: string[], top = 100): Promise<WorkItem[]> {
    const ids = await this.wiql(project, '[System.AssignedTo] = @Me', types, top);
    return ids.length ? this.workItems(ids) : [];
  }

  /** The project's saved queries (flat list queries only), for the "saved query" pick-up mode. */
  async savedQueries(project: string): Promise<{ id: string; name: string }[]> {
    type Node = { id: string; name: string; path?: string; isFolder?: boolean; queryType?: string; children?: Node[] };
    const r = await this.call<{ value: Node[] }>(`${encodeURIComponent(project)}/_apis/wit/queries?$depth=2&$expand=minimal`);
    const out: { id: string; name: string }[] = [];
    const walk = (n: Node) => {
      if (!n.isFolder && (!n.queryType || n.queryType === 'flat')) out.push({ id: n.id, name: n.path ?? n.name });
      for (const c of n.children ?? []) walk(c);
    };
    r.value.forEach(walk);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Open work items returned by a saved query. */
  async queryWorkItems(project: string, queryId: string): Promise<WorkItem[]> {
    const r = await this.call<{ workItems?: { id: number }[] }>(`${encodeURIComponent(project)}/_apis/wit/wiql/${encodeURIComponent(queryId)}`);
    const ids = (r.workItems ?? []).map((w) => w.id).slice(0, 50);
    if (!ids.length) return [];
    return (await this.workItems(ids)).filter((w) => !['Closed', 'Done', 'Removed', 'Resolved'].includes(w.state));
  }

  async workItems(ids: number[]): Promise<WorkItem[]> {
    const fields = ['System.Title', 'System.WorkItemType', 'System.State', 'System.Description', 'Microsoft.VSTS.Common.AcceptanceCriteria', 'Microsoft.VSTS.TCM.ReproSteps'];
    const r = await this.call<{ value: { id: number; fields: Record<string, string>; _links?: { html?: { href: string } } }[] }>(
      `_apis/wit/workitems?ids=${ids.join(',')}&fields=${fields.join(',')}`
    );
    return r.value.map((w) => {
      const f = w.fields;
      const parts = [
        f['System.Description'] && `Description:\n${stripHtml(f['System.Description'])}`,
        f['Microsoft.VSTS.TCM.ReproSteps'] && `Steps to reproduce:\n${stripHtml(f['Microsoft.VSTS.TCM.ReproSteps'])}`,
        f['Microsoft.VSTS.Common.AcceptanceCriteria'] && `Acceptance criteria:\n${stripHtml(f['Microsoft.VSTS.Common.AcceptanceCriteria'])}`
      ].filter(Boolean);
      return {
        id: w.id,
        title: f['System.Title'] ?? `Work item ${w.id}`,
        type: f['System.WorkItemType'] ?? 'Task',
        state: f['System.State'] ?? '',
        description: parts.join('\n\n') || '(No description in the work item.)',
        url: w._links?.html?.href ?? ''
      };
    });
  }

  /** Add a discussion comment. Written as a history entry, which every Azure DevOps and TFS version supports. */
  /** Files attached to a work item, and pictures pasted into its description, steps or criteria. */
  async attachmentsOf(id: number): Promise<{ url: string; name: string }[]> {
    type Rel = { rel: string; url: string; attributes?: { name?: string } };
    const w = await this.call<{ relations?: Rel[]; fields?: Record<string, string> }>(`_apis/wit/workitems/${id}?$expand=relations`);
    const out = (w.relations ?? []).filter((r) => r.rel === 'AttachedFile').map((r) => ({ url: r.url, name: r.attributes?.name ?? 'attachment' }));
    const html = ['System.Description', 'Microsoft.VSTS.TCM.ReproSteps', 'Microsoft.VSTS.Common.AcceptanceCriteria'].map((f) => w.fields?.[f] ?? '').join(' ');
    let n = 1;
    for (const m of html.matchAll(/<img[^>]+src="([^"]+)"/gi)) {
      const src = m[1].replace(/&amp;/g, '&');
      if (!/\/_apis\/wit\/attachments\//i.test(src) || out.some((o) => o.url.split('?')[0] === src.split('?')[0])) continue;
      const fileName = /[?&]fileName=([^&]+)/i.exec(src)?.[1];
      out.push({ url: src, name: fileName ? decodeURIComponent(fileName) : `picture-${n++}.png` });
    }
    return out;
  }

  /** Download a work item attachment with the same sign-in. */
  async download(url: string, maxBytes: number): Promise<Buffer> {
    const authHeader = await this.auth();
    const u = new URL(url);
    if (new URL(orgUrl(this.org)).host !== u.host) throw new Error('Attachment is on another server.');
    if (!u.searchParams.has('download')) u.searchParams.set('download', 'true');
    const res = await this.fetchFn(u.toString(), { headers: authHeader ? { Authorization: authHeader } : {} });
    if (!res.ok || !res.arrayBuffer) throw new Error(`Download failed (${res.status}).`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('Attachment is larger than 25 MB.');
    return buf;
  }

  async comment(_project: string, workItemId: number, text: string): Promise<void> {
    const html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    await this.call(`_apis/wit/workitems/${workItemId}`, 'PATCH', [{ op: 'add', path: '/fields/System.History', value: html }], 'application/json-patch+json');
  }

  async findPullRequest(project: string, repoId: string, branch: string): Promise<{ id: number; url: string } | null> {
    const r = await this.call<{ value: { pullRequestId: number }[] }>(
      `${encodeURIComponent(project)}/_apis/git/repositories/${repoId}/pullrequests?searchCriteria.sourceRefName=refs/heads/${encodeURIComponent(branch)}&searchCriteria.status=active`
    );
    const pr = r.value[0];
    return pr ? { id: pr.pullRequestId, url: this.prUrl(project, repoId, pr.pullRequestId) } : null;
  }

  async createPullRequest(
    project: string,
    repoId: string,
    o: { branch: string; target: string; title: string; description: string; workItemId: number | null; draft: boolean }
  ): Promise<{ id: number; url: string }> {
    const r = await this.call<{ pullRequestId: number }>(`${encodeURIComponent(project)}/_apis/git/repositories/${repoId}/pullrequests`, 'POST', {
      sourceRefName: `refs/heads/${o.branch}`,
      targetRefName: `refs/heads/${o.target}`,
      title: o.title.slice(0, 400),
      description: o.description.slice(0, 3900),
      isDraft: o.draft,
      workItemRefs: o.workItemId ? [{ id: String(o.workItemId) }] : []
    });
    return { id: r.pullRequestId, url: this.prUrl(project, repoId, r.pullRequestId) };
  }

  private prUrl(project: string, repoId: string, id: number): string {
    return `${orgUrl(this.org)}/${encodeURIComponent(project)}/_git/${repoId}/pullrequest/${id}`;
  }
}
