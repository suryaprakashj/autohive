/**
 * The environment for every git command AutoHive runs. Git never prompts in a terminal here
 * (there is none). For an on-premises Azure DevOps Server, git first tries the Windows sign-in
 * (http.emptyAuth), as Visual Studio does, so no sign-in window has to appear. With a personal
 * access token, git sends it for that server only. Settings go through GIT_CONFIG_* variables,
 * never the command line, so the token never shows in the process list.
 */
export interface GitAuth {
  /** Server address, e.g. https://tfs.contoso.com/tfs/ */
  server: string;
  auth: 'git' | 'pat' | 'windows';
  pat?: string | null;
}

let source: () => GitAuth | null = () => null;
export function setGitAuth(fn: () => GitAuth | null): void {
  source = fn;
}

export function gitConfigFor(a: GitAuth | null): [string, string][] {
  if (!a || !a.server) return [];
  let origin: string;
  try {
    origin = new URL(a.server).origin;
  } catch {
    return [];
  }
  const cloud = /dev\.azure\.com|visualstudio\.com/i.test(origin);
  const out: [string, string][] = [];
  if (!cloud) {
    // Sign in with the Windows login, as Visual Studio does. Newer Git turns NTLM off unless the
    // server is trusted: trust only this one server, and only for AutoHive's own git commands.
    out.push([`http.${origin}/.emptyAuth`, 'true']);
    out.push([`http.${origin}/.allowNTLMAuth`, 'true']);
  }
  if (a.auth === 'pat' && a.pat) out.push([`http.${origin}/.extraHeader`, `Authorization: Basic ${Buffer.from(':' + a.pat).toString('base64')}`]);
  return out;
}

export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: '0' };
  let pairs: [string, string][] = [];
  try {
    pairs = gitConfigFor(source());
  } catch {
    pairs = [];
  }
  if (pairs.length) {
    env.GIT_CONFIG_COUNT = String(pairs.length);
    pairs.forEach(([k, v], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = k;
      env[`GIT_CONFIG_VALUE_${i}`] = v;
    });
  }
  return env;
}

/** A clearer message for the sign-in failures people actually see. */
export function explainGitError(msg: string): string {
  if (/NTLM authentication has been disabled/i.test(msg)) {
    return (
      msg.trim() +
      ' — Your Git turned off Windows (NTLM) sign-in for this server. AutoHive normally allows it for your TFS server only; if this still appears, run once in a command prompt: git config --global http.<your server>.allowNTLMAuth true (the exact line is in the message above), or use a personal access token in Settings → Connections.'
    );
  }
  if (/user cancell?ed dialog|could not read username|authentication failed|terminal prompts disabled|401/i.test(msg)) {
    return (
      msg.trim() +
      ' — Git needed a sign-in and could not get one here. Fix: in AutoHive Settings → Connections, use Windows sign-in or a personal access token (AutoHive then signs git in with it too), ' +
      'or sign in once with Git Bash so Git Credential Manager remembers it.'
    );
  }
  return msg.trim();
}
