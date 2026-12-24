import fs from 'node:fs';
import path from 'node:path';
import type { ProjectProfile } from '../shared/types';

const SKIP = new Set(['node_modules', '.git', 'bin', 'obj', 'dist', 'build', 'target', '.angular', '.vs', '.idea', 'out', 'coverage']);

/** List files up to `depth` folders deep, skipping build output and dependencies. */
function scan(root: string, depth = 3): string[] {
  const found: string[] = [];
  const walk = (dir: string, level: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (level < depth && !SKIP.has(e.name) && !e.name.startsWith('.')) walk(full, level + 1);
      } else found.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root, 0);
  return found;
}

const dirOf = (rel: string) => {
  const d = path.posix.dirname(rel);
  return d === '.' ? '' : d;
};

/**
 * Look at a repository and work out what it is and how to build and test it.
 * The commands are run by the bees from the repository root, so each one names its folder.
 */
export function detectProfile(repoPath: string): ProjectProfile {
  const files = scan(repoPath);
  const p: ProjectProfile = { kinds: [], build: [], test: [], lint: [], needs: [] };
  const need = (t: string) => !p.needs.includes(t) && p.needs.push(t);
  const has = (re: RegExp) => files.filter((f) => re.test(f));

  // .NET: prefer one solution file at the shallowest level; otherwise the project files.
  const slns = has(/\.(sln|slnx)$/).sort((a, b) => a.split('/').length - b.split('/').length);
  const csprojs = has(/\.(cs|fs|vb)proj$/);
  if (slns.length || csprojs.length) {
    p.kinds.push('.NET');
    need('dotnet');
    const target = slns[0] ?? (csprojs.length === 1 ? csprojs[0] : '');
    const arg = target ? ` ${target}` : '';
    p.build.push(`dotnet build${arg}`);
    if (slns.length || csprojs.some((c) => /test/i.test(c))) p.test.push(`dotnet test${arg}`);
  }

  // Node / Angular / React: every package.json with scripts, Angular ones named as such.
  for (const pkgFile of has(/(^|\/)package\.json$/)) {
    let pkg: { scripts?: Record<string, string> } = {};
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(repoPath, pkgFile), 'utf8'));
    } catch {
      continue;
    }
    const dir = dirOf(pkgFile);
    const isAngular = files.includes(dir ? `${dir}/angular.json` : 'angular.json');
    const kind = isAngular ? 'Angular' : 'Node';
    if (!p.kinds.includes(kind)) p.kinds.push(kind);
    need('npm');
    const npm = (script: string, extra = '') => `npm${dir ? ` --prefix ${dir}` : ''} ${script === 'test' ? 'test' : `run ${script}`}${extra}`;
    const s = pkg.scripts ?? {};
    if (s.build) p.build.push(npm('build'));
    if (s.test && !/no test specified/.test(s.test)) p.test.push(npm('test', isAngular ? ' -- --watch=false --browsers=ChromeHeadless' : ''));
    if (s.lint) p.lint.push(npm('lint'));
  }

  // Java
  // The shallowest pom.xml is the parent of any modules below it.
  const pom = has(/(^|\/)pom\.xml$/).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (pom) {
    p.kinds.push('Java (Maven)');
    need('java');
    need('mvn');
    const f = dirOf(pom) ? ` -f ${pom}` : '';
    p.build.push(`mvn -q -B -DskipTests package${f}`);
    p.test.push(`mvn -q -B test${f}`);
  }
  const gradle = has(/(^|\/)build\.gradle(\.kts)?$/).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (gradle) {
    p.kinds.push('Java (Gradle)');
    need('java');
    const dir = dirOf(gradle);
    const wrapper = files.includes(dir ? `${dir}/gradlew` : 'gradlew');
    if (!wrapper) need('gradle');
    const g = wrapper ? `./${dir ? dir + '/' : ''}gradlew` : 'gradle';
    const pd = dir && !wrapper ? ` -p ${dir}` : '';
    p.build.push(`${g} build -x test${pd}`);
    p.test.push(`${g} test${pd}`);
  }

  // Python
  if (has(/(^|\/)(pyproject\.toml|requirements\.txt|setup\.py)$/).length) {
    p.kinds.push('Python');
    need('python');
    p.test.push('python -m pytest');
  }

  // Go
  if (files.includes('go.mod')) {
    p.kinds.push('Go');
    need('go');
    p.build.push('go build ./...');
    p.test.push('go test ./...');
  }

  return p;
}
