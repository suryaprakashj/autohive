import { useEffect, useState } from 'react';
import type { AboutInfo } from '../shared/types';
import { hive, useHive } from './api';
import { Logo } from './components';

/** The main changes of each version, in plain words. The newest first. */
export const WHATS_NEW: { version: string; items: string[] }[] = [
  {
    version: '0.10.3',
    items: [
      'The app no longer carries its original source code inside the .exe (a source map was included by mistake), and its code is minified.',
      'The .exe cannot be started as a plain Node.js program or with debugging switches, and only loads its own packed code.',
      'A license: all rights reserved.'
    ]
  },
  {
    version: '0.10.2',
    items: [
      'The usage limits now hold inside a step: a bee is stopped the moment its Claude usage reaches the task’s (or the day’s) limit, instead of only between steps. It keeps its conversation, and Allow more carries on where it stopped.',
      'A bee that is stopped this way still counts what it used, so the totals stay right.',
      'New cell warns when a task asks to go through a whole project: that reads thousands of files and can cost $20 or more in one step.'
    ]
  },
  {
    version: '0.10.1',
    items: [
      'Long names with no spaces (like CostRegisterValidationService…) and long paths now wrap inside their box everywhere: the Inbox list, the Hive, task titles, messages, History and dialogs, at every window size and in every theme.',
      'The decision bar is more compact, so more of the conversation shows.'
    ]
  },
  {
    version: '0.10.0',
    items: [
      'One view for a task on the Hive, the Inbox and History: the steps at the top, one conversation like a Claude chat, and your decision pinned at the bottom saying exactly what you approve. A waiting task opens with its decision right there.',
      'Inbox groups: Waiting for you, Bees working on your reply, Ready for review, Later. Next waiting (Ctrl+.).',
      'Bees answer like a Claude chat: short first, the full detail folded under Details. They reuse what is already there and take the simplest way first, and say so before anything would overwrite saved data.',
      'Asked where the changes go, bees list every file with its path, by layer, with what stays untouched and the build and deploy order.',
      'Bees can show a UI sketch: shown safely with no internet, with Open full size, Open in browser and Save as image. It never goes into your project.',
      'Chat and the bee’s answer are connected: “Updated the plan after your chat”, What changed side by side, Use this version, and Update the plan with what we agreed.',
      'Remove, Delete for good (Undo for 10 seconds) and Do it later at every stage. Removed tasks wait in History with Restore. Stop a working bee and the task waits for you.',
      'Do it later: later today, tomorrow morning, next working day, a date, or until you bring it back. It comes back exactly where it was, with a notification.'
    ]
  },
  {
    version: '0.9.0',
    items: [
      'Choose bees for a task (Plan only, Plan then code, Code then test…), in New cell and From Boards, with a default for each project.',
      'Continue with another bee when a task is done: same task, same conversation. A finished task carries on as a follow-up.',
      'Edit a message you sent and send it again, like Claude (↑ in an empty chat box edits your last one). Redo a step with a note, and keep the note as a rule.',
      'Ask a finished task why, and Why? on any change in View changes: the bee that did it answers.',
      'Copy the plan for the work item, a check-in comment, and your stand-up.',
      'Logs: AutoHive finds the errors first (on your PC, no Claude). Configs from UAT, PROD and others are compared with DEV, secrets hidden; a config change request with an email draft.',
      'Back up and share your setup; a backup before every upgrade. Test my setup tries on your PC what could not be tried when AutoHive was built.',
      'A rough guide to time and usage before a task starts, from your own past tasks.'
    ]
  },
  {
    version: '0.8.0',
    items: [
      'The Lead bee: one Claude conversation does the whole task, step by step (understand, investigate, plan, code, build and test). The Reviewer checks it with fresh eyes. Switch on the Bees page.',
      'Bees know exactly what they may do: no more asking you to change permissions, no stray folders in your project, and two refusals of the same tool stop the step early.',
      'Read-only files (TFVC server workspace): a clear one-line reason and “Check out and retry”.',
      'Send to the Coder from the chat when a reading bee is asked for a change.',
      'Sleep and restart safety: work that broke off carries on in the same conversation with Continue.',
      'Every stop has a one-line reason and its button. Time per step and time waiting for you.',
      'Edit and delete every rule, built-in ones too. A clear message when Git is missing.',
      'Settings in sections with Find a setting; spelling and autocorrect; sidebar labels; Open in Visual Studio; usage this week; keyboard shortcuts; morning summary; this About page.'
    ]
  },
  {
    version: '0.7.0',
    items: [
      'Bees read other projects (read only), and ask like Claude when they need one you have not connected.',
      'We work only in DEV: a built-in rule. Simple bugs go straight to the fix.',
      'Talk to the bees at any time in the chat; each bee remembers its conversation.',
      'Rules are reworded clearly before saving. Notifications say “AutoHive”.'
    ]
  },
  {
    version: '0.6.0',
    items: ['Themes and dark mode, hide the sidebar, line comments in View changes, project notes, health check, shelve for review, search, templates, usage limit per task.']
  }
];

const SHORTCUTS: [string, string][] = [
  ['Ctrl+N', 'New cell'],
  ['Ctrl+K', 'Find a task (History search)'],
  ['Ctrl+1 … Ctrl+7', 'Hive, Inbox, Bees, Rules, Projects, History, Settings'],
  ['Ctrl+B', 'Hide or show the sidebar'],
  ['Ctrl+.', 'Next task waiting for you'],
  ['L', 'Do the open task later'],
  ['Delete', 'Delete the open task (or the ones ticked in History)'],
  ['Ctrl+Enter', 'Send (chat, answers, comments)'],
  ['↑', 'Edit your last message (in an empty chat box)'],
  ['Esc', 'Close a window']
];

/** Settings → About: version, what's new, details for when something goes wrong. */
export function About() {
  const { state, toast, act } = useHive();
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [older, setOlder] = useState(false);
  useEffect(() => {
    void hive()
      .about()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);
  const details = info
    ? [
        `AutoHive ${info.version}${info.builtOn ? ` (built ${info.builtOn.slice(0, 10)})` : ''}`,
        `Claude Code: ${info.claude}`,
        `Git: ${info.git}`,
        `Visual Studio tf.exe: ${info.tf}`,
        `Electron ${info.electron} · Chromium ${info.chromium} · Node ${info.node}`,
        `Windows: ${info.windows}`,
        `Data folder: ${info.dataFolder}`,
        ...(state.config.setupTest
          ? [`Test my setup (${state.config.setupTest.at.slice(0, 16).replace('T', ' ')}):`, ...state.config.setupTest.items.map((i) => `  ${i.ok === true ? 'OK' : i.ok === false ? 'PROBLEM' : '--'} ${i.label}: ${i.detail}`)]
          : [])
      ]
    : [];
  const [latest, ...rest] = WHATS_NEW;
  return (
    <section className="card col about" id="s-about">
      <div className="about-head">
        <span className="about-logo" aria-hidden="true">
          <Logo size={48} />
        </span>
        <div className="col" style={{ gap: 2 }}>
          <h2 style={{ margin: 0 }}>AutoHive</h2>
          <span className="muted">
            Version {state.version}
            {info?.builtOn ? ` · built on ${new Date(info.builtOn).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}
          </span>
        </div>
      </div>

      <div className="col" style={{ gap: 6 }}>
        <h3>What’s new in {latest.version}</h3>
        <ul className="about-list">
          {latest.items.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => act(() => hive().saveConfig({ whatsNewSeen: '' }))}>
          Show the What’s new tour again
        </button>
        <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} aria-expanded={older} onClick={() => setOlder(!older)}>
          {older ? 'Hide earlier versions ▲' : 'Earlier versions ▼'}
        </button>
        {older &&
          rest.map((v) => (
            <div key={v.version} className="col" style={{ gap: 4 }}>
              <b className="small">{v.version}</b>
              <ul className="about-list small">
                {v.items.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          ))}
      </div>

      <div className="col" style={{ gap: 6 }}>
        <h3>Keyboard shortcuts</h3>
        <table className="list shortcuts">
          <tbody>
            {SHORTCUTS.map(([k, v]) => (
              <tr key={k}>
                <td>
                  <kbd>{k}</kbd>
                </td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <span className="small muted">Shortcuts never fire while you type in a text box, except Ctrl+Enter and Esc.</span>
      </div>

      <div className="col" style={{ gap: 6 }}>
        <h3>Details</h3>
        <span className="small muted">For when something goes wrong: copy these into a message.</span>
        {info ? <pre className="about-details">{details.join('\n')}</pre> : <span className="small muted">Reading…</span>}
        <div className="row">
          <button
            className="btn small"
            disabled={!info}
            onClick={() =>
              void navigator.clipboard
                .writeText(details.join('\n'))
                .then(() => toast('Details copied.'))
                .catch(() => toast('Could not copy.', true))
            }
          >
            Copy details
          </button>
          <button className="btn small" disabled={!info?.logFolder} onClick={() => info && void hive().openPath(info.logFolder)}>
            Open log folder
          </button>
        </div>
      </div>

      <p className="small muted about-credit">Developed by Surya Prakash J · © 2026 Surya Prakash J. All rights reserved.</p>
    </section>
  );
}
