import type { Bee, BeeOutcome, BugLevel, Cell, DbRequest, InvestigationCheck, PlanOption, Project, ThreadMessage, ToolKey } from '../shared/types';
import { normalizeProject } from '../shared/types';

const RESULT_MARK = 'AUTOHIVE_RESULT';

export function defaultBees(): Bee[] {
  const b = (o: Omit<Bee, 'enabled'> & { enabled?: boolean }): Bee => ({ enabled: true, ...o });
  return [
    b({
      id: 'lead', name: 'Lead', order: 0.5, model: 'opus', tools: ['read', 'search', 'edit', 'build', 'gitRead'], maxRetries: 2, timeoutMin: 45, gate: false,
      outcomes: ['question', 'too_large'],
      role: 'Does the whole task in one conversation, like one developer from start to finish: understand, investigate (bugs), plan, code, build and test. Stops where you decide. The Reviewer checks its work with fresh eyes.',
      instructions: `You are the lead developer on this task: a senior developer who sees it through from start to finish. You do the whole task yourself, in this one conversation, one step at a time: Understand, Investigate (bugs only), Plan, Code, Build and test.
AutoHive tells you which step you are on and what you may do in it. Do only that step, then end with the result line: the developer may approve, decide or change direction between steps.
Everything you read and decide stays in this conversation. Do not read a file again unless it changed; build on what you already found.
Keep the work the size of the task: a small, clear change gets a short plan and a quick fix.
A separate Reviewer bee checks your work with fresh eyes at the end.`
    }),
    b({
      id: 'triage', name: 'Triage', order: 1, model: 'haiku', tools: ['read', 'search'], maxRetries: 1, timeoutMin: 10, gate: false,
      outcomes: ['question', 'too_large'],
      role: 'Reads each work item and decides: start it, ask a question, or split it.',
      instructions: `Read the work item and look briefly at the code it is about.
Decide one of:
- done: the goal is clear, it can be checked, and it fits in one pull request. Summarise it in 3 lines for the next bee.
- question: something essential is missing. Ask the specific questions, numbered.
- too_large: it should be split. Propose the split as separate work items.
Never guess missing requirements.`
    }),
    investigatorBee(),
    b({
      id: 'planner', name: 'Planner', order: 2, model: 'opus', tools: ['read', 'search', 'gitRead'], maxRetries: 1, timeoutMin: 30, gate: true,
      outcomes: ['question', 'too_large'],
      role: 'Studies the code, compares 2 to 4 ways to do the task, and picks one with pros and cons.',
      instructions: `You are a senior developer and solution architect. Do not change any file.
1. Understand: restate the goal, acceptance criteria (mark ones you derived), scope in and out, assumptions, open questions.
2. Investigate: find the files, patterns and tests involved; where the project is a git repository, use git log and blame for past changes. For a bug, find the root cause with evidence. Cite file paths.
3. Consider: edge cases, data and migrations, API compatibility, performance, security, error handling, other modules, testing, deployment and rollback.
4. Propose 2 to 4 genuinely different approaches, always including the simplest. For each: summary, pros, cons, risk, effort.
5. Compare them (correctness weighs most, then risk and maintainability), pick one, say why it wins, why the others lost, and what would change the decision.
6. Plan the chosen approach as small numbered steps with files and tests (for a bug, the failing test first) and a definition of done.

Write the whole plan in Markdown as your final answer. Also include the approaches as a fenced block, exactly like this:
\`\`\`autohive-options
[{"name": "Option A: ...", "summary": "...", "pros": ["..."], "cons": ["..."], "risk": "Low|Medium|High", "effort": "S|M|L", "score": 4.2, "recommended": true}]
\`\`\`
If a blocking question stops you from planning, report question instead.`
    }),
    b({
      id: 'coder', name: 'Coder', order: 3, model: 'opus', tools: ['read', 'search', 'edit', 'build', 'gitRead'], maxRetries: 2, timeoutMin: 45, gate: false,
      outcomes: ['question'],
      role: 'Follows the approved plan and writes the code on its own branch.',
      instructions: `Follow the approved plan step by step. Read the files it names first.
Match the patterns and conventions already in the project. No unrelated refactoring.
After each step, build and run the relevant tests with the project's commands.
If reviewer notes are given, fix every must-fix item.
If the plan turns out to be wrong, stop and report question with the reason instead of inventing a new design.
Do not commit, check in or push: AutoHive handles your changes.`
    }),
    b({
      id: 'tester', name: 'Tester', order: 4, model: 'sonnet', tools: ['read', 'search', 'edit', 'build'], maxRetries: 2, timeoutMin: 30, gate: false,
      outcomes: [],
      role: 'Adds tests for every requirement and edge case, then runs the whole test suite.',
      instructions: `Map each acceptance criterion and edge case in the plan to a test. Add the missing tests in the project's existing test style.
Run the full test suite and the linter with the project's commands.
Only edit test files, unless a test reveals a real bug: then fix the smallest possible thing and say so.
Never weaken, skip or delete an existing test to make it pass. If tests still fail after your fixes, report failed with the details.`
    }),
    b({
      id: 'reviewer', name: 'Reviewer', order: 5, model: 'opus', tools: ['read', 'search', 'gitRead'], maxRetries: 2, timeoutMin: 20, gate: false,
      outcomes: ['changes'],
      role: 'Checks the change like a strict senior developer and sends it back if needed.',
      instructions: `Review the changes against the plan: use the changes diff file if one is listed above, otherwise git diff against the base branch. Do not change any file.
Check: correctness against the acceptance criteria, edge cases, error handling, security, performance, test coverage and quality, consistency with existing patterns, and anything changed that the plan did not ask for.
Report done if it is good to merge. Report changes with a numbered list of must-fix items (file and line) if not. Nice-to-have items do not block.`
    }),
    b({
      id: 'reporter', name: 'Reporter', order: 6, model: 'haiku', tools: ['read', 'gitRead'], maxRetries: 1, timeoutMin: 10, gate: false,
      outcomes: [],
      role: 'Writes the pull request description. AutoHive then opens the pull request in Azure Repos.',
      instructions: `Write a pull request description in Markdown as your final answer, under 3,000 characters:
## What changed and why
## Approach (and the alternatives rejected, from the plan)
## Risks and how to verify
## Tests added
## Open questions or assumptions
Base it on the plan, the review and the changes (the diff file if one is listed above, otherwise git diff against the base branch).`
    })
  ];
}

/** Turn a bee's tool list into Claude Code permission rules for this project. */
export function toolRules(tools: ToolKey[], project: Project): string[] {
  const rules: string[] = [];
  const bash = (cmd: string) => rules.push(`Bash(${cmd})`, `Bash(${cmd} *)`);
  if (tools.includes('read')) rules.push('Read');
  if (tools.includes('search')) rules.push('Grep', 'Glob');
  if (tools.includes('edit')) rules.push('Edit', 'Write');
  if (tools.includes('build')) {
    for (const c of [...project.profile.build, ...project.profile.test, ...project.profile.lint]) {
      const cmd = c.trim().replace(/\s+/g, ' ');
      bash(cmd);
      // Let bees narrow a run (e.g. dotnet test --filter X) for tools whose first words are safe.
      const words = cmd.split(' ');
      const keep = ['dotnet', 'mvn', 'go', 'gradle'].includes(words[0]) || /gradlew$/.test(words[0]) ? 2 : words[0] === 'python' ? 3 : 0;
      if (keep && words.length > keep) bash(words.slice(0, keep).join(' '));
    }
  }
  if (tools.includes('gitRead')) for (const c of ['git status', 'git diff', 'git log', 'git show', 'git blame']) bash(c);
  return [...new Set(rules)];
}

export interface PromptContext {
  /** Rules this bee must follow (built-in and yours). */
  rules?: string[];
  /** The conversation with the developer so far. */
  thread?: ThreadMessage[];
  /** True when the project is a TFVC workspace (the PAL database rule applies). */
  tfvc?: boolean;
  /** What earlier tasks learned about this project. */
  notes?: string[];
  /** Earlier tasks that touched the same code: a line each. */
  related?: string[];
  bee: Bee;
  cell: Cell;
  project: Project;
  stageNumber: number;
  stageCount: number;
  previous: { bee: string; file: string }[];
  /** Files attached to the task, with full paths. */
  attachments?: { name: string; path: string; kind: string; textPath?: string; errors?: string; env?: string }[];
  /** Differences between attached configs and DEV (secrets hidden), when configs were attached. */
  configDiff?: string;
  reviewNotes?: string;
  /** Bees work directly in the developer's project folder. */
  direct?: boolean;
  /** The folder the bee works in (the project folder or its own worktree). */
  folder?: string;
  /** Other projects the bee may read (never change): connected, allowed for this task, or your other AutoHive projects. */
  others?: { name: string; path: string; how?: string; kind: 'connected' | 'allowed' | 'project' }[];
  /** The bee may ask to read a project that is not listed (an access request). */
  canAskAccess?: boolean;
  /** The developer wrote in the chat while the task waits: answer them. */
  chatTurn?: boolean;
  /** This task's own AutoHive folder: where extra files for the developer go. */
  taskDir?: string;
  /** The run before this one broke off (AutoHive closed or the PC slept). */
  interrupted?: 'closed' | 'slept';
}

/** Plain words for how a connected project is used. */
const HOW: Record<string, string> = { api: 'its API is called by this project', database: 'shares a database with this project', library: 'a library this project uses', other: 'related to this project' };

/** Where the bee is and what else it may read: real folders, never AutoHive's names for them. */
function whereThingsAre(x: PromptContext): string[] {
  const out = ['', '## Where things are'];
  if (x.folder) out.push(`- This task's project, ${x.project.name}: ${x.folder} (the current folder${x.direct ? '' : ', a separate worktree'}). Change files only here.`);
  const others = x.others ?? [];
  if (others.length) {
    out.push('- Other projects you may read to follow a call into another service. Read only: never change anything in them.');
    for (const o of others) {
      const why = o.kind === 'connected' ? HOW[o.how ?? 'other'] ?? HOW.other : o.kind === 'allowed' ? 'allowed by the developer for this task' : 'another of the developer\'s projects';
      out.push(`  - ${o.name}: ${o.path} (${why})`);
    }
  }
  out.push(
    '- Project names in AutoHive (like "TaskTrack - DEV_Feature_Office") are labels, not folders: use the folder paths above. Search them yourself; never ask the developer where code or config is.'
  );
  out.push(
    '- When code leaves this project (an HttpClient call, a base URL in appsettings.json or web.config, a WCF or SOAP client, a linked server, a queue), it goes to another service. Name that service, find its code in the projects above and follow the call there.'
  );
  if (x.canAskAccess) {
    out.push(
      "- If that service's code is not in any folder above, ask to read it with this block, then report question with a one-line summary (the developer allows it or not; AutoHive finds the folder):",
      '```autohive-access',
      '{"name": "TaskTrack.Api", "why": "plain reason: what you need to see there", "hints": ["NotificationServiceClient", "NotificationController"]}',
      '```',
      '  If the developer says no, carry on without it and write what you could not see as an assumption.'
    );
  }
  return out;
}

/** How every bee works: like a senior colleague in a chat. */
const HOW_TO_WORK = [
  '',
  '## How to work',
  '- Work like a senior developer talking with a colleague in a chat: think it through, use plain words, get to the point.',
  '- Work things out yourself first: read the code and the config in the folders above. Ask the developer only what you truly cannot find there, at most three questions at a time, each with why it matters.',
  '- Match the size of your work to the task: a small, clear problem gets a short, direct answer. Do not add steps, checks or options just to look thorough.',
  '- Reuse before building: before you design anything new, look for what the code already has that does the job or most of it (an existing screen, popup, flag, API, stored procedure, refresh or Apply button). Say what you found and build on it.',
  '- Recommend the simplest approach that works first: the fewest new objects, and no change to existing procedures unless it is needed. Propose a bigger design only if the simple one cannot meet the need, and say why.',
  "- Never propose something that overwrites the developer's saved data (for example rebuilding a saved screen from master data) without saying so plainly and offering the option that keeps it.",
  '- When you compare two times, prefer two from the same clock (both from the database, not one from the database and one from the application server).',
  '',
  '## How to write your answer',
  '- Answer like Claude in a chat: start with your answer or recommendation and how it works in a few plain lines, then a short list of what changes and any decisions for the developer.',
  '- Put the full detail (the code trace, every option you considered, all the risks) under a last heading "## Details". AutoHive shows it folded, for when the developer wants it.',
  '- When the developer asks a follow-up question, answer exactly that question, directly.',
  '- When you say where changes will go (in a plan, or when asked), list every file with its path from the project root, grouped by layer (database, service, SLL or API, UI), with a one-line change for each, the new files, what is not touched, and the order to build and deploy.',
  '- When the task involves a screen (a banner, a popup, a new column, a page) and seeing it would help, add a UI sketch: one self-contained HTML page in a block that starts with ```autohive-mockup name="short-name" and ends with ```. Use example data, the project\'s look where you can see it, and small toggles for its states (for example "Tab has unsaved changes"). No links, scripts or fonts from the internet: it is shown with no internet. It is only a picture for the developer, never part of the code: never write it into the project.'
];

export function buildPrompt(x: PromptContext): string {
  const { bee, cell, project } = x;
  const p = project.profile;
  const lines = [
    `# AutoHive: ${bee.name} bee${bee.step ? `, step ${bee.step}` : ''} (step ${x.stageNumber} of ${x.stageCount})`,
    bee.session === 'lead'
      ? `You are the Lead bee in AutoHive, a team of AI developer bees. ${bee.role}`
      : `You are the ${bee.name} bee in AutoHive, a team of AI developer bees. ${bee.role}`,
    ...(bee.leadIntro ? ['', '## How you work', bee.leadIntro] : []),
    '',
    `## The task`,
    `${cell.workItemId ? `Azure Boards work item #${cell.workItemId}` : 'Task'} (${cell.kind}): ${cell.title}`,
    '',
    cell.description,
    '',
    `## The project`,
    x.direct
      ? `Project ${project.name} (${p.kinds.join(', ') || 'unknown stack'}). The current folder is the developer's own project folder${
          project.vcs === 'tfvc' ? ', a TFVC (Team Foundation) workspace: there is no git here' : ''
        }. Your edits stay as pending changes for the developer to review; AutoHive shows them as a diff.`
      : `Project ${project.name} (${p.kinds.join(', ') || 'unknown stack'}). The current folder is a separate git worktree on branch ${cell.branch}, made from ${project.defaultBranch}.`,
    p.build.length ? `Build: ${p.build.join(' ; ')}` : 'No build command is set.',
    p.test.length ? `Test: ${p.test.join(' ; ')}` : 'No test command is set.',
    p.lint.length ? `Lint: ${p.lint.join(' ; ')}` : '',
    project.protectedPaths.length ? `Never change anything under: ${project.protectedPaths.join(', ')}` : '',
    ...whereThingsAre(x),
    ...HOW_TO_WORK
  ];
  if (x.notes?.length) {
    lines.push('', '## What we know about this project (learned in earlier tasks; trust it, but say so if the code now shows otherwise)');
    for (const n of x.notes) lines.push(`- ${n}`);
  }
  if (x.related?.length) {
    lines.push('', '## Earlier tasks that touched the same code (look at them before you start)');
    for (const r of x.related) lines.push(`- ${r}`);
  }
  if (x.attachments?.length) {
    lines.push('', '## Files attached to this task (look at them: they explain the task)');
    lines.push('Open each with the Read tool; it reads images (screenshots) and PDFs. For Word documents, read the text version.');
    lines.push(...attachmentLines(x));
  }
  if (x.previous.length) {
    lines.push('', '## Work done by the bees before you (read these files first)');
    for (const pr of x.previous) lines.push(`- ${pr.bee}: ${pr.file}`);
  }
  if (cell.limits?.length) {
    lines.push('', '## Limits for this task (from the developer: always follow them)');
    for (const l of cell.limits) lines.push(`- ${l}`);
  }
  if (x.thread?.length) {
    lines.push('', '## Conversation with the developer (oldest first)');
    let budget = 80_000;
    for (const m of x.thread) {
      const t = m.text.length > 15_000 ? m.text.slice(0, 15_000) + '\n[...cut...]' : m.text;
      if (budget - t.length < 0) {
        lines.push('[earlier messages left out for length]');
        break;
      }
      budget -= t.length;
      lines.push('', `### ${m.from === 'you' ? 'Developer' : `${m.bee ?? 'Bee'} bee`} (${m.at.slice(0, 16).replace('T', ' ')})`, t);
      if (m.files?.length) lines.push(`(Attached: ${m.files.join(', ')}; see the files list above.)`);
    }
  }
  if (cell.humanNotes.length) {
    lines.push('', '## From the beekeeper (the developer), most recent last');
    for (const n of cell.humanNotes) lines.push(`- ${n}`);
  }
  if (x.reviewNotes) lines.push('', '## Reviewer notes to fix', x.reviewNotes);
  if (cell.isBug) {
    lines.push(
      '',
      '## This task is a bug',
      '- Know the cause before changing code. Start with what the error and the code show; go deeper only when the code does not explain it. Not every bug needs a code change.',
      '- Keep fixes minimal and leave unrelated behaviour alone. Name the exact files, methods and queries, and say why the fix solves the cause.',
      '- For a SQL change, also give a re-runnable deploy script, the script to undo it, and a test that runs the old and the new version inside BEGIN TRAN ... ROLLBACK.'
    );
    lines.push(...simpleFixLines(cell, bee), ...depthLines(cell, bee));
  }
  if (x.rules?.length) {
    lines.push('', '## Rules you must follow');
    for (const r of x.rules) lines.push(`- ${r}`);
    if (bee.outcomes.includes('changes')) lines.push('- Check the changes against every rule above. A broken rule is a must-fix item: name the rule.');
  }
  if (x.configDiff) lines.push(...configRequestLines());
  if (x.tfvc) {
    lines.push(
      '',
      '## Changes to the PAL database',
      'If a fix needs any change in the PAL database (the shared admin database), never make or plan it as a change you apply. Give it as a request for the DB team, in this block (AutoHive shows it to the developer; nothing is ever sent):',
      '```autohive-request',
      '{"title": "...", "why": "plain reason", "script": "the exact script for the DB team to review", "rollback": "the script that undoes it", "email": {"subject": "...", "body": "a short email to the DB team, without a To line"}}',
      '```'
    );
  }
  lines.push(
    '',
    bee.step ? `## This step: ${bee.step}` : '## Your instructions',
    bee.instructions,
    ...(bee.step ? [`Do only the ${bee.step} step now, then end with the result line.`] : []),
    ...whatYouCanDo(x),
    '',
    '## Rules',
    x.direct
      ? '- Change files only inside this folder. Never commit, check in, shelve, push, switch branches, deploy, or touch production systems or secrets. Do not change files you do not need to.'
      : '- Change files only inside this worktree. Never push, switch branches, deploy, or touch production systems or secrets.',
    '- If something blocks you, say so plainly instead of guessing.',
    ...(x.chatTurn
      ? ['- The developer has just written to you (the last message in the conversation above). Answer them directly, like in a chat; if it changes your answer, give the updated version in full, starting with its usual heading (## Plan, ## Root cause or ## The fix).']
      : []),
    ...resultLines(x)
  );
  return tidy(lines);
}

/** Attached files, with the errors AutoHive found in logs and the config differences, read first. */
function attachmentLines(x: PromptContext): string[] {
  const out: string[] = [];
  for (const a of x.attachments ?? []) {
    out.push(`- ${a.name} (${a.kind}${a.env ? `, a config from ${a.env}` : ''}): ${a.textPath ? `${a.textPath} (text of ${a.path})` : a.path}`);
    if (a.errors) out.push(`  AutoHive found the errors in this log: read ${a.errors} first. Open the log itself only if they do not explain the bug, and then only around the lines given.`);
  }
  if (x.configDiff)
    out.push(
      `- How the attached configs differ from DEV (secrets hidden): ${x.configDiff}. The code is the same in every environment, so for a bug seen only in one environment, look at these differences first.`
    );
  return out;
}

/** How to ask for a config change in an environment the developer's team does not run. */
function configRequestLines(): string[] {
  return [
    '',
    '## A config change in QA, UAT, Pre-prod or PROD',
    'If the cause is a config value in one of those environments, you cannot change it there (a dedicated team runs those servers). Give it as a request in this block (AutoHive shows it to the developer; nothing is ever sent or applied). Never write a password, key or token in it:',
    '```autohive-config',
    '{"title": "...", "environment": "UAT", "setting": "appSettings › ReminderIntervalMinutes", "current": "99999", "suggested": "30", "why": "plain reason", "undo": "how to put it back", "email": {"subject": "...", "body": "a short email to the team that runs that environment, without a To line"}}',
    '```'
  ];
}

const tidy = (lines: string[]) => lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');

/** Exactly what this bee may do here, so it never tries what it is not allowed and never asks for more. */
export function whatYouCanDo(x: Pick<PromptContext, 'bee' | 'project' | 'folder' | 'taskDir'>): string[] {
  const { bee, project } = x;
  const p = project.profile;
  const edits = bee.tools.includes('edit');
  const can = ['read files', 'search the code'];
  if (edits) can.push(`change and create files in ${x.folder ?? 'the project folder'}`);
  if (bee.tools.includes('build')) {
    const cmds = [...p.build, ...p.test, ...p.lint];
    can.push(cmds.length ? `run these commands only: ${cmds.join(' ; ')}` : 'run the build and test commands (none are set for this project)');
  }
  if (bee.tools.includes('gitRead')) can.push('read Git history (status, diff, log, show, blame)');
  const cannot = [
    ...(edits ? [] : [`change, create or delete any file (you only read: describe the change in your answer; the Coder${bee.session === 'lead' ? ' step' : ' bee'} makes it after the developer's OK)`]),
    'delete files',
    'run any other command',
    'reach the internet'
  ];
  return [
    '',
    '## What you can do here',
    `- You can: ${can.join('; ')}.`,
    `- You cannot: ${cannot.join('; ')}.`,
    '- AutoHive sets these permissions on purpose (company IT rules). Never ask the developer to change permissions, Claude Code\'s permission mode or its settings, and never work around a refused tool. If a tool is refused, do not try it again: say in one line what you needed, and carry on with what you can do.',
    `- Extra files for the developer (a validation script, a script for the DB team, notes) go in ${x.taskDir ?? "this task's AutoHive folder"} (not in the project) or straight into your answer. Never create new folders in the project unless the plan needs them.`,
    ...(edits ? ['- If you created a file in the project by mistake, list it under "remove" in the result line: AutoHive removes it (only files you created in this task).'] : []),
    '- The project may have a CLAUDE.md with instructions for Claude Code. Follow its coding guidance; where it says where to save outputs, or how to ask for permissions, the rules here come first.'
  ];
}

/** A simple bug whose fix is known: make exactly that fix. */
function simpleFixLines(cell: Cell, bee: Bee): string[] {
  if (cell.level !== 'simple' || !bee.tools.includes('edit')) return [];
  return [
    bee.session === 'lead'
      ? '- This is a simple bug: you found the cause and the fix in the Investigate step. Make exactly that fix, build, and run the tests near it. Do not redesign.'
      : "- This is a simple bug: the Investigator's answer (in the files above) has the cause and the fix. Make exactly that fix, build, and run the tests near it. Do not redesign."
  ];
}

/** The developer's choice of depth for a bug, as an instruction. */
function depthLines(cell: Cell, bee: Bee): string[] {
  if (bee.id !== 'investigator' && bee.when !== 'bugs') return [];
  if (cell.depth === 'quick')
    return ['- The developer says this is a simple bug: give the root cause and the fix now, from the code. No checks unless the code truly cannot show the cause (then say why in one line).'];
  if (cell.depth === 'full') return ['- The developer wants a full investigation: treat it as complex.'];
  return [];
}

/** The line every answer must end with. */
function resultLines(x: PromptContext): string[] {
  const { bee, cell } = x;
  const allowed: BeeOutcome[] = ['done', ...bee.outcomes, 'failed'];
  const extra: string[] = [];
  if (x.stageNumber === 1 && cell.isBug == null) extra.push('"kind": "bug|requirement"');
  if (bee.id === 'investigator' || bee.when === 'bugs') extra.push('"level": "simple|medium|complex"', '"levelWhy": "one plain sentence: why"');
  if (x.thread?.some((m) => m.from === 'you')) extra.push('"limits": ["only limits the developer stated for this task, as short sentences"]');
  if (bee.tools.includes('edit')) extra.push('"remove": ["only files you created in the project by mistake"]');
  else if (x.chatTurn) extra.push('"forCoder": true if the developer asked for a change you cannot make (AutoHive then offers to send it to the Coder)');
  extra.push('"learned": ["optional: lasting facts about this project worth remembering for future tasks (where things are, how they are wired), not about this task"]');
  const out = [
    `- End your answer with exactly one line in this form, and nothing after it:`,
    `${RESULT_MARK} {"status": "${allowed.join('|')}", "summary": "one or two plain sentences for the developer", "question": "only when status is question"${extra.length ? ', ' + extra.join(', ') : ''}}`
  ];
  if (extra.some((e) => e.startsWith('"kind"'))) out.push('Set "kind" to bug when something that should work does not; to requirement for new features and changes.');
  return out;
}

/**
 * The next message in a bee's own conversation (Claude Code carries on where it left off, so it
 * already has the task and everything it read): only what is new since its last turn.
 */
export function followUpPrompt(x: PromptContext & { since: { thread: number; notes: number; step?: string }; chatTurn?: boolean; granted?: string[] }): string {
  const { bee, cell } = x;
  const newStep = !!bee.step && x.since.step !== bee.id && !x.chatTurn;
  const lines = [`# AutoHive: ${bee.name} bee${bee.step ? `, step ${bee.step}` : ''}, carrying on (step ${x.stageNumber} of ${x.stageCount})`];
  if (x.interrupted)
    lines.push(
      '',
      `## Your last turn broke off (${x.interrupted === 'slept' ? 'the PC went to sleep' : 'AutoHive was closed'})`,
      'Look at what you already did (the files you changed are still there) and carry on from there. Do not start again from the beginning.'
    );
  const fresh = (x.thread ?? []).slice(x.since.thread).filter((m) => m.from === 'you');
  if (fresh.length) {
    lines.push('', '## New from the developer');
    for (const m of fresh) {
      lines.push('', `### Developer (${m.at.slice(0, 16).replace('T', ' ')})`, m.text);
      if (m.files?.length) lines.push(`(Attached: ${m.files.join(', ')}; see the files below.)`);
    }
  }
  const notes = cell.humanNotes.slice(x.since.notes).filter((n) => !fresh.some((m) => n.includes(m.text)));
  if (notes.length) {
    lines.push('', '## From the developer');
    for (const n of notes) lines.push(`- ${n}`);
  }
  if (x.granted?.length) {
    lines.push('', '## Now you may read');
    for (const g of x.granted) lines.push(`- ${g} (read only)`);
  }
  if (x.attachments?.length) {
    lines.push('', '## Files attached to this task');
    lines.push(...attachmentLines(x));
  }
  const others = x.previous.filter((pr) => !(bee.session === 'lead' && pr.bee === bee.name));
  if (others.length) {
    lines.push('', '## Work by the bees so far (read any that changed since your last turn)');
    for (const pr of others) lines.push(`- ${pr.bee}: ${pr.file}`);
  }
  if (cell.limits?.length) {
    lines.push('', '## Limits for this task (always follow them)');
    for (const l of cell.limits) lines.push(`- ${l}`);
  }
  if (x.reviewNotes) lines.push('', '## Reviewer notes to fix', x.reviewNotes);
  if (x.rules?.length) {
    lines.push('', '## Rules you must follow (as before)');
    for (const r of x.rules) lines.push(`- ${r}`);
  }
  if (cell.isBug) lines.push(...simpleFixLines(cell, bee), ...depthLines(cell, bee));
  if (x.others?.length) {
    lines.push('', '## Other projects you may read (read only)');
    for (const o of x.others) lines.push(`- ${o.name}: ${o.path}`);
  }
  if (newStep) lines.push('', `## Next step: ${bee.step}`, bee.instructions, ...whatYouCanDo(x));
  lines.push(
    '',
    '## What to do now',
    x.chatTurn
      ? 'The developer is talking with you while the task waits. Answer them directly, like in a chat. If what they say changes your answer (root cause, plan or fix), or they ask you to update it with what you agreed, give the complete updated version, starting with its usual heading (## Plan, ## Root cause or ## The fix), with its options block if it had one. Use status done unless you now need something from them (question).'
      : newStep
        ? `Do the ${bee.step} step now, building on everything you already know from this conversation. Do only this step.`
        : 'Carry on with your work, taking the above into account. Follow your instructions from the start of this conversation.',
    ...resultLines(x)
  );
  return tidy(lines);
}

export interface ParsedResult {
  outcome: BeeOutcome;
  summary: string;
  question?: string;
  body: string;
  kind?: 'bug' | 'requirement';
  limits?: string[];
  learned?: string[];
  level?: BugLevel;
  levelWhy?: string;
  /** Files the bee created in the project by mistake (AutoHive removes them). */
  remove?: string[];
  /** A reading bee was asked for a change it cannot make. */
  forCoder?: boolean;
}

/** Read the bee's final answer and the status line it must end with. */
export function parseResult(text: string, isError: boolean, allowed: BeeOutcome[]): ParsedResult {
  const idx = text.lastIndexOf(RESULT_MARK);
  if (idx >= 0) {
    const body = text.slice(0, idx).trim();
    const jsonText = text.slice(idx + RESULT_MARK.length).trim().split(/\r?\n/)[0];
    try {
      const j = JSON.parse(jsonText) as { status?: string; summary?: string; question?: string; kind?: string; limits?: unknown; learned?: unknown; level?: string; levelWhy?: string; remove?: unknown; forCoder?: unknown };
      const outcome = (['done', 'failed', ...allowed].includes(j.status ?? '') ? j.status : 'failed') as BeeOutcome;
      return {
        outcome,
        summary: (j.summary ?? '').trim() || lastLine(body),
        question: j.question?.trim() || undefined,
        body,
        kind: j.kind === 'bug' || j.kind === 'requirement' ? j.kind : undefined,
        limits: Array.isArray(j.limits) ? j.limits.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 10) : undefined,
        learned: Array.isArray(j.learned) ? j.learned.map(String).map((s) => s.trim()).filter((s) => s.length > 8).slice(0, 8) : undefined,
        level: j.level === 'simple' || j.level === 'medium' || j.level === 'complex' ? j.level : undefined,
        levelWhy: typeof j.levelWhy === 'string' && j.levelWhy.trim() ? j.levelWhy.trim().slice(0, 300) : undefined,
        remove: Array.isArray(j.remove) ? j.remove.map(String).filter(Boolean).slice(0, 20) : undefined,
        forCoder: j.forCoder === true || undefined
      };
    } catch {
      /* fall through */
    }
  }
  if (isError) return { outcome: 'failed', summary: lastLine(text) || 'The bee stopped with an error.', body: text };
  return { outcome: 'done', summary: lastLine(text), body: text };
}

const lastLine = (t: string) => t.trim().split(/\r?\n/).filter(Boolean).pop()?.slice(0, 300) ?? '';

/** Pull the planner's structured approaches out of its plan, for the option cards in the Inbox. */
export function parseOptions(plan: string): PlanOption[] {
  const m = plan.match(/```autohive-options\s*([\s\S]*?)```/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[1]) as Partial<PlanOption>[];
    return arr.slice(0, 6).map((o, i) => ({
      name: String(o.name ?? `Option ${String.fromCharCode(65 + i)}`),
      summary: String(o.summary ?? ''),
      pros: Array.isArray(o.pros) ? o.pros.map(String) : [],
      cons: Array.isArray(o.cons) ? o.cons.map(String) : [],
      risk: String(o.risk ?? ''),
      effort: String(o.effort ?? ''),
      score: typeof o.score === 'number' ? o.score : null,
      recommended: !!o.recommended
    }));
  } catch {
    return [];
  }
}

/** Marks the Investigator instructions of 0.5 and 0.6, so saved copies are brought up to date. */
export const OLD_INVESTIGATOR = /First round:\s*\n1\. Understand/;

/** The Investigator: finds a bug's cause like a senior developer: a quick look first, deeper only when needed. Changes no code. */
export function investigatorBee(): Bee {
  return {
    id: 'investigator', name: 'Investigator', order: 1.5, model: 'opus', tools: ['read', 'search', 'gitRead'], maxRetries: 1, timeoutMin: 30, gate: true,
    enabled: true, when: 'bugs',
    outcomes: ['question'],
    role: 'Finds the cause of a bug like a senior developer: a quick look at the error and the code first, a deeper investigation with you only when the code does not explain it. Changes no code.',
    instructions: `You find the cause of bugs before anyone changes code, like a senior developer. Do not change any file. Never run SQL or call other systems yourself.

Start quick; go deeper only when needed:
1. Quick look: read the error message, stack trace and screenshots, then the code they point to. Follow calls into other services in the projects listed under "Where things are".
2. Decide how hard it is from what you found, not from the title:
   - simple: the code itself shows the cause (an overflow, a null, a wrong type, a missing check, a wrong condition, UI text or layout); it happens every time; one place in the code.
   - medium: a likely cause in the code that needs one confirmation (a config value, one query result, one log line).
   - complex: the code looks right; no error, only slowness or a timeout; only in UAT/PROD or only sometimes; depends on data volume; several services involved.
   If what you find later is not what you expected, move up a level and say why in one line. Never add checks just to be thorough.
3. simple: report done straight away, with:
   ## Root cause (file and line, and the proof from the code)
   ## The fix (the exact change: the code before and after)
   ## How to verify
   medium: if you need the confirmation, ask for at most two checks (report question). Then report done with: ## Root cause, ## Evidence, ## The fix, ## How to verify.
   complex: work in rounds, as below.

Complex bugs, in rounds:
- Trace the full flow (UI, API, services and other projects, stored procedures, tables, synonyms, linked servers), citing files and lines. Read error codes precisely (for example, SQL error -2 is a client-side command timeout: find the real timeout in the code or framework).
- The possible causes (usually two to four): how each would cause the symptom, how likely it is, and why it could happen in UAT or PROD but not in DEV. Code, procedures and scripts are the same in every environment, so look at what differs: data volume and shape, config values, scheduled jobs and timing, outside services.
- Checks to confirm or rule out each cause, in the checks block below: what each proves and how to read each result. Prefer read-only checks (SELECT, system views, query plans, logs). Where: dev (the developer runs it in DEV), uat-info (a log, a config file or a URL from UAT or PROD, which the developer can send; nothing else is possible there), logs (DEV logs: where to look and for what). Where you can, reproduce the UAT situation in DEV, for example with DEV test data shaped like UAT's.
- Report question with a one-line summary of what you need.
- Later rounds: analyse the results the developer sent. Rule out what the evidence does not support, and say why. Ask for more checks only if you are still unsure.
- When the evidence confirms the cause, report done with: ## Root cause, ## Evidence, ## Confirmed and assumed, ## Still unknown, ## Fix needed? (code change / no code change: data, configuration, index or infrastructure / unsure), and ## The fix when a code change is clear. What you could not see in UAT or PROD is an assumption, not a question.
If the developer asks you to conclude, conclude with what you have and list the assumptions.

Safety for every script you suggest:
- Read-only wherever possible. Anything that writes or locks: DEV only, inside BEGIN TRAN ... ROLLBACK, with SET LOCK_TIMEOUT, on a temporary copy (for example ##table) instead of real shared tables. Say so next to it.
- Before any ALTER of a procedure, tell the developer to script out the current version as a backup.
- Before you state a fact about the code (a code value, who calls what), search the codebase and cite where you found it.
- If the developer asks what you are trying to find, answer in plain words first.

Checks block format:
\`\`\`autohive-checks
[{"id": "A", "title": "...", "env": "dev|uat-info|logs", "kind": "sql|api|log|step", "body": "the exact query or steps, or which log, config value or URL to send", "proves": "what it shows, and how to read each result", "readOnly": true}]
\`\`\``
  };
}

/** Pull an investigating bee's checks out of its answer. */
export function parseChecks(text: string): InvestigationCheck[] {
  const out: InvestigationCheck[] = [];
  for (const m of text.matchAll(/```autohive-checks\s*([\s\S]*?)```/g)) {
    try {
      const arr = JSON.parse(m[1]) as Partial<InvestigationCheck>[];
      for (const [i, c] of arr.entries()) {
        out.push({
          id: String(c.id ?? String.fromCharCode(65 + out.length + i)),
          title: String(c.title ?? 'Check'),
          env: String(c.env ?? 'dev').toLowerCase(),
          kind: (['sql', 'api', 'log', 'step'].includes(String(c.kind)) ? c.kind : 'step') as InvestigationCheck['kind'],
          body: String(c.body ?? ''),
          proves: String(c.proves ?? ''),
          readOnly: c.readOnly !== false
        });
      }
    } catch {
      /* a broken block is shown as text */
    }
  }
  return out;
}

/** Pull DB team requests (changes only the DB team may make) out of a bee's answer. */
export function parseRequests(text: string): DbRequest[] {
  const out: DbRequest[] = [];
  for (const m of text.matchAll(/```autohive-request\s*([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(m[1]);
      for (const r of Array.isArray(raw) ? raw : [raw]) {
        out.push({
          title: String(r.title ?? 'Request for the DB team'),
          why: String(r.why ?? ''),
          script: String(r.script ?? ''),
          rollback: String(r.rollback ?? ''),
          email: { subject: String(r.email?.subject ?? r.title ?? ''), body: String(r.email?.body ?? '') }
        });
      }
    } catch {
      /* shown as text */
    }
  }
  return out;
}

/** Config change requests for an environment the developer's team does not run. */
export function parseConfigRequests(text: string): import('../shared/types').ConfigRequest[] {
  const out: import('../shared/types').ConfigRequest[] = [];
  for (const m of text.matchAll(/```autohive-config\s*([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(m[1]);
      for (const r of Array.isArray(raw) ? raw : [raw]) {
        out.push({
          title: String(r.title ?? 'Config change request'),
          environment: String(r.environment ?? ''),
          setting: String(r.setting ?? ''),
          current: String(r.current ?? ''),
          suggested: String(r.suggested ?? ''),
          why: String(r.why ?? ''),
          undo: String(r.undo ?? ''),
          email: { subject: String(r.email?.subject ?? r.title ?? ''), body: String(r.email?.body ?? '') }
        });
      }
    } catch {
      /* shown as text */
    }
  }
  return out;
}

/** A bee's requests to read another project. */
export function parseAccess(text: string): { name: string; why: string; hints: string[] }[] {
  const out: { name: string; why: string; hints: string[] }[] = [];
  for (const m of text.matchAll(/```autohive-access\s*([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(m[1]);
      for (const r of Array.isArray(raw) ? raw : [raw]) {
        const name = String(r.name ?? '').trim();
        if (name) out.push({ name: name.slice(0, 120), why: String(r.why ?? '').trim().slice(0, 600), hints: Array.isArray(r.hints) ? r.hints.map(String).slice(0, 8) : [] });
      }
    } catch {
      /* shown as text */
    }
  }
  return out;
}

/** The answer without the machine-readable blocks (they are shown as cards). */
export const withoutBlocks = (text: string) => text.replace(/```autohive-(options|checks|request|access|config|mockup)[\s\S]*?```/g, '').trim();

/** UI sketches a bee drew (```autohive-mockup name="..."```): self-contained HTML pages, shown sandboxed. */
export function parseMockups(text: string): { name: string; html: string }[] {
  const out: { name: string; html: string }[] = [];
  for (const m of text.matchAll(/```autohive-mockup(?:[ \t]+name="([^"]*)")?[^\n]*\n([\s\S]*?)```/g)) {
    const html = m[2].trim();
    if (html) out.push({ name: (m[1] || `sketch-${out.length + 1}`).replace(/[^\w .-]/g, '').slice(0, 60) || `sketch-${out.length + 1}`, html });
  }
  return out;
}

/** A sketch made safe to show: no network at all (a strict content security policy goes first in the page). */
export function sealMockup(html: string): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
  // The policy goes before anything of the sketch, so nothing in it can run before the policy applies.
  return `<!doctype html><meta charset="utf-8">${csp}${html.replace(/^\s*<!doctype[^>]*>/i, '')}`;
}

/** A bee as a Claude Code agent file, for .claude/agents/<name>.md. */
export function beeToMarkdown(b: Bee): string {
  const tools = toolRules(b.tools, normalizeProject({ id: '', profile: { kinds: [], build: ['<build command>'], test: ['<test command>'], lint: [], needs: [] } }));
  return `---
name: ${b.id}
description: ${b.role.replace(/\n/g, ' ')}
tools: ${tools.join(', ')}
model: ${b.model}
---

# ${b.name} bee
${b.role}

${b.instructions}

# Limits
- Tries before asking: ${b.maxRetries}
- Time limit: ${b.timeoutMin} minutes
`;
}
