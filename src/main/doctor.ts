import type { ToolCheck } from '../shared/types';
import { run } from './util';

interface Probe {
  cmd: string;
  args: string[];
  hint: string;
}

const PROBES: Record<string, Probe> = {
  claude: { cmd: 'claude', args: ['--version'], hint: 'Install Claude Code and sign in, or set its path in Settings.' },
  git: { cmd: 'git', args: ['--version'], hint: 'Install Git for Windows.' },
  dotnet: { cmd: 'dotnet', args: ['--version'], hint: 'Install the .NET SDK so the bees can build and test.' },
  npm: { cmd: 'npm', args: ['--version'], hint: 'Install Node.js (it includes npm).' },
  java: { cmd: 'java', args: ['-version'], hint: 'Install a JDK.' },
  mvn: { cmd: 'mvn', args: ['-v'], hint: 'Install Apache Maven.' },
  gradle: { cmd: 'gradle', args: ['--version'], hint: 'Install Gradle, or add the Gradle wrapper to the project.' },
  python: { cmd: 'python', args: ['--version'], hint: 'Install Python.' },
  go: { cmd: 'go', args: ['version'], hint: 'Install Go.' }
};

/** Check that the tools AutoHive and the projects' commands need are on this PC. */
export async function checkTools(names: string[], claudePath: string): Promise<ToolCheck[]> {
  return Promise.all(
    names.map(async (name): Promise<ToolCheck> => {
      const p = PROBES[name] ?? { cmd: name, args: ['--version'], hint: `Install ${name}.` };
      const cmd = name === 'claude' ? claudePath : p.cmd;
      const r = await run(cmd, p.args, { timeoutMs: 30_000 });
      const out = (r.stdout || r.stderr).trim().split(/\r?\n/)[0] ?? '';
      const ok = r.code === 0;
      const where = name === 'claude' && ok && /[\\/]/.test(cmd) ? ` · ${cmd}` : '';
      return { name, ok, version: ok ? out.slice(0, 80) + where : '', hint: ok ? undefined : p.hint };
    })
  );
}
