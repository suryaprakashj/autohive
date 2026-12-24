# AutoHive User Manual

*For version 0.10.3. Written for everyone: no technical knowledge needed to follow it.*

---

## Contents

1. [What is AutoHive?](#1-what-is-autohive)
2. [Words you will see](#2-words-you-will-see)
3. [Before you start](#3-before-you-start)
4. [Starting AutoHive for the first time](#4-starting-autohive-for-the-first-time)
5. [A quick tour of the screen](#5-a-quick-tour-of-the-screen)
6. [Give the bees a task](#6-give-the-bees-a-task)
7. [Watch the bees work](#7-watch-the-bees-work)
8. [When the bees need you](#8-when-the-bees-need-you)
9. [Talk to the bees](#9-talk-to-the-bees)
10. [Check the changes and finish](#10-check-the-changes-and-finish)
11. [Later, Stop, Remove and Delete](#11-later-stop-remove-and-delete)
12. [Cost and limits](#12-cost-and-limits)
13. [What the bees will never do](#13-what-the-bees-will-never-do)
14. [Settings you may want to change](#14-settings-you-may-want-to-change)
15. [Keyboard shortcuts](#15-keyboard-shortcuts)
16. [Tips for good results](#16-tips-for-good-results)
17. [Problems and what to do](#17-problems-and-what-to-do)

---

## 1. What is AutoHive?

AutoHive is a Windows app that gives your development work to a team of **AI helpers called bees**.

Think of it like a small team in your office:

- **You** are the boss (the *Beekeeper*). You give the work and make the decisions.
- **The bees** do the work: they understand the task, find the cause of a bug, make a plan, change the code and test it.
- **AutoHive** is the office manager. It passes the work from step to step and **stops to ask you** whenever a decision is yours.

The bees use **Claude Code**, the AI tool already installed on your PC, with your own login.

> **In one line:** you give a task → the bees work → they ask you when needed → you check the result → you check it in yourself.

---

## 2. Words you will see

| Word | What it means |
|---|---|
| **Bee** | An AI helper that does one kind of job (plan, code, test, review…). |
| **Lead bee** | The main bee. It does a task from start to end, step by step, like one developer. |
| **Cell** or **task** | One piece of work, for example "Fix the login bug". Each task is a **hexagon** on the Hive page. |
| **Hive** | The main page, where you see all tasks. |
| **Inbox** | The list of tasks that are **waiting for you**. |
| **Honey** | Finished work, ready for you to check. |
| **Step** | One stage of a task: Understand → Investigate → Plan → Code → Build and test. |
| **Work item** | A task from Azure Boards (TFS), with a number like #225811. |

---

## 3. Before you start

Your PC needs:

- **Windows 10 or 11**
- **Claude Code**, installed and signed in. (To check: open Command Prompt and type `claude --version`. If you see a number, it is fine.)
- **Git for Windows** (AutoHive uses it privately to keep track of changes)
- The tools your project normally needs to build, for example **Visual Studio / .NET** or **Node.js**

You do **not** need admin rights. AutoHive needs no installation.

---

## 4. Starting AutoHive for the first time

1. Copy **AutoHive-0.10.3-portable.exe** to any folder you can write to (for example `D:\Tools`).
2. **Double-click** it.
3. A short setup asks four things:

| Step | What to do |
|---|---|
| **1. Data folder** | Pick a folder on your PC where AutoHive keeps its files, for example `D:\AutoHive-Data`. Do not use a network drive or OneDrive. |
| **2. Claude Code** | AutoHive finds Claude Code by itself. Just click Next. |
| **3. Azure DevOps** | Type your TFS address (for example `https://tfs.company.com/tfs`) and sign in. You can skip this if you do not use work items. |
| **4. First project** | Pick your project folder (the folder you open in Visual Studio). |

4. The Hive starts **paused** and in **Manual** mode, so nothing happens until you say so. Click **Wake the hive** on the Hive page when you are ready.

> **Tip:** Manual mode is the safest. The bees stop after every step and wait for your OK.

---

## 5. A quick tour of the screen

![The Hive page](docs/manual/01-hive.jpg)

The **menu on the left** has the pages:

| Page | What it is for |
|---|---|
| **Hive** | All your tasks as hexagons, and what the bees are doing right now. |
| **Inbox** | Tasks that are waiting for you. The orange number shows how many. |
| **Bees** | Your bees: what each one does. You can change them if you like. |
| **Rules** | Rules every bee must follow, for example "we only work in DEV". |
| **Projects** | Your project folders and their settings. |
| **History** | All past tasks. You can search them. |
| **Settings** | Limits, theme, notifications, connections and more. |

**Hexagon colours** on the Hive page:

| Colour | Meaning |
|---|---|
| Yellow / light | A bee is **working** on it |
| **Orange** | It **needs you** (a question, an approval or a problem) |
| **Green** | **Honey**: finished and ready for you to check |
| Grey | Waiting in line |
| Grey with a 🕒 clock | You put it off for **later** |

You can hide the left menu with **«** (or **Ctrl+B**) to get more space.

---

## 6. Give the bees a task

There are two ways.

### Way 1: New cell (type it yourself)

![The New cell window](docs/manual/02-new-cell.jpg)

1. On the Hive page click **+ New cell** (or press **Ctrl+N**).
2. Choose the **Project**.
3. If you have a work item, type its **number** and click **Fetch**. The title and description fill in by themselves. Otherwise write a **Title** and **What should be done**.
4. Add pictures, PDFs or Word files if they help: click **Add files…**, drag them in, or paste a screenshot with **Ctrl+V**.
5. Choose **Who does this task?**:
    - **All the bees**: the normal way (understand, plan, code, test, review).
    - **Choose bees**: for example *Plan only*, when you just want a plan and no code changes.
6. Click **Add to the hive**.

### Way 2: From Boards (pick your work items)

1. On the Hive page click **+ From Boards**.
2. Tick the work items you want the bees to take.
3. Click to add them.

> **Write a good task:** say *what* is wrong or *what* you want, *where* (screen, page, file) and *how you will know it works*. Error messages and screenshots help a lot.

---

## 7. Watch the bees work

Click any hexagon to open the task. Every task looks the same on the Hive, in the Inbox and in History:

- **At the top:** the title and the **steps** as small round labels: **✓** done (with the time), **●** working now or waiting for you (with how long), **○** still to come. Click a step to see everything about it.
- **In the middle:** one **conversation**, like a chat. Your task, the bees' answers ("Lead bee · Plan"), your messages on the right, and your decisions as lines across.
- **At the bottom:** the **decision bar**. It always says what you can do now.

While a bee works you see a line like *"Lead bee · Code is working · 3 min"*. You can still write to it: your message is read in its next turn.

The **Buzz** list on the Hive page shows the latest news from all tasks.

---

## 8. When the bees need you

When a task needs you:

- Its hexagon turns **orange**.
- It appears in the **Inbox**.
- Windows shows a **notification**. Click it to open the task.

![A plan waiting for approval](docs/manual/03-inbox-plan.jpg)

The Inbox has four groups:

| Group | What it means |
|---|---|
| **Waiting for you** | You need to decide or answer something. |
| **Bees working on your reply** | You answered; a bee is on it. It stays here (greyed) so you can follow it. |
| **Ready for your review** | The work is finished. Please check it. |
| **Later** | Tasks you put off for later. |

**Next waiting →** (or **Ctrl+.**) jumps to the next task that needs you.

### What the bees may ask you, and what to do

| You see | What it means | What you do |
|---|---|---|
| **Approving: Plan …** | The bee made a plan. Sometimes it shows options (A, B…) with the recommended one marked. | Read it. Click the option you want, then **Approve and continue**. Or write what to change and click **Ask to redo**. |
| **Cause found, with the fix** | A simple bug: the bee found the cause and the fix. | **Fix it**, or **Investigate fully** if you are not sure. |
| **The investigation is done: your decision** | The bee found the root cause of a harder bug. | **Propose a fix**, or **Finish: no code change** (for example, when the cause is data or a configuration). |
| **Run the checks above** | The bee needs facts only you can get, for example the result of a query on DEV. | Run each check, paste the result in its box (or **skip** it), then **Send results**. |
| **The bee asks you** | A question. | Type your answer and click **Send answer and continue**. |
| **Asks to read another project** | The bee wants to look at another project's code (read only). | **Allow for this task**, **Always allow** or **Deny**. |
| **Stuck** (red line) | Something stopped the bee. The line says why and what to do. | Click the button on that line, for example **Retry**, **Continue** or **Allow $3 more**. |
| **Ready for your review** | The work is done. | See [section 10](#10-check-the-changes-and-finish). |

![Checks to run](docs/manual/06-checks.jpg)

### UI sketches

When a picture helps, a bee can show a **UI sketch**: a small drawing of a screen. It works offline and never goes into your project. Buttons: **Open full size**, **Open in browser**, **Save as image**.

![A UI sketch inside an answer](docs/manual/04-sketch.jpg)

---

## 9. Talk to the bees

You can chat with the bees about any task, just like chatting with Claude.

1. Type in the box in the decision bar.
2. Click **Send** (or press **Ctrl+Enter**).
3. The bee answers in the conversation, then the task waits for you again.

Good things to ask:

- "Why did you choose option B?"
- "Will this change the figures users already saved?"
- "Which files will you change?"

**Answers are short first.** The long explanation is folded under **Details**. Click it to read more.

### When a chat changes the plan

If your chat leads to a new version of the plan:

- The answer shows **"Updated the plan after your chat"**.
- **What changed** shows the old and the new version side by side.
- **Use this version** goes back to the old version if you prefer it.
- If you talked but the plan was not rewritten, click **Update the plan with what we agreed**.

![What changed: old and new side by side](docs/manual/05-what-changed.jpg)

### Fix a message you sent

Made a mistake? Click **Edit** on your message (or press **↑** in the empty box), change it and send again. The bee forgets its old answer and answers again.

### Do a step again

Open a step (click it at the top of the task) and choose **Redo this step…** with a note about what to do differently.

![The details of a step](docs/manual/14-step-details.jpg)

---

## 10. Check the changes and finish

When a task is **Ready for your review** (green):

![Ready for review](docs/manual/08-review.jpg)

1. Click **Review changes**. You see every file the bees changed, old and new side by side.
2. Do you not like a change? Tick the file and click **Undo selected**. That file goes back to how it was.
3. Do you want a small correction? Click a line number, write a comment, and click **Send comments to the Coder** (it shows how many). The bee fixes it.
4. Do you want something bigger changed? Write it in the box and click **Request changes**.
5. Happy with it? **Build and test it yourself**, then **check it in yourself** from Visual Studio. You can use **Check-in comment** to get a ready-made comment to copy.
6. Click **Mark done (I checked it in)**.

Other useful buttons:

- **Shelve** (TFVC): puts the bees' changes in a shelveset so your lead can review them in Visual Studio. AutoHive only does this when you click it.
- **Download PDF summary** (in the **⋯** menu): a one or two page summary of the task for your team.
- **Continue with…**: give the work to another bee next, or make a follow-up task.

> **Important:** AutoHive **never checks in, merges or deploys**. You always do that yourself.

---

## 11. Later, Stop, Remove and Delete

Every task has a **⋯** button at the top right:

![The ⋯ menu](docs/manual/09-menu.jpg)

### Do it later (key: **L**)

Busy? Put a task off.

![Do it later](docs/manual/10-later.jpg)

1. Choose when it comes back: **Later today**, **Tomorrow morning**, **Next working day**, **Pick a date and time**, or **Until I bring it back**.
2. Add a note for yourself if you like ("waiting for the DB team").
3. Click **Postpone**.

The task turns grey with a 🕒 clock. It comes back **exactly where it was**, with a notification. **Bring back now** brings it back any time.

If a bee is working when you postpone, you choose: **Stop now** or **Let it finish this step first**.

### Stop

While the bees work, the decision bar has **Stop**. The bee stops and the task waits for you. Click **Continue** when you are ready, or **I will take it from here**.

### Remove from the hive

Takes the task off the Hive. It is not deleted: it waits in **History → Removed**. Click **Restore** to put it back exactly where it was.

### Delete for good (key: **Delete**)

![Delete for good](docs/manual/11-delete.jpg)

Deletes the task and everything AutoHive kept for it (conversation, answers, files, logs).

- You have **10 seconds to Undo**.
- It **never** deletes your project folder, and never touches TFS.
- If the bees' changes are still in your folder, AutoHive tells you. Deleting the task does **not** undo those changes. Use **View changes** to undo them first if you want.

In **History** you can tick several tasks and delete or restore them together.

![History with removed tasks](docs/manual/12-history.jpg)

---

## 12. Cost and limits

Every time a bee works, it uses Claude. AutoHive shows the cost of each task (for example **$0.80**) and of the week, under the Hive title.

**What makes a task cost more?** How much the bees have to read.

| Task | Typical cost |
|---|---|
| A small, clear bug or change | Cents to a few dollars |
| "Analyse the whole project" | Can be **$20 or more** in one step |

**To keep costs low:**

- Keep tasks **small**: one screen, one module or one flow at a time.
- Give the error message, the screen and the file if you know them.
- Use **Plan only** when you just want a plan.

**Limits protect you** (Settings → Bees and limits):

- **Usage limit per task**: $3 by default. When a task reaches it, the bee **stops right there** and the task waits for you. Click **Allow $3 more** to let it carry on where it stopped.
- **Daily usage limit**: optional. The same, for the whole day.

![Limits in Settings](docs/manual/13-settings-limits.jpg)

> **Is it real money?** The amounts come from Claude Code. If your company pays for Claude with an **API key**, they are billed. If Claude Code is signed in with a **Claude plan**, they show what the same work would cost and count toward your plan's usage. Ask your IT team which one you have.

---

## 13. What the bees will never do

You can relax. The bees will **never**:

- Check in, merge, deploy or switch branches
- Delete your project folder or your files
- Send emails. (They can *write* an email draft for you. You send it yourself.)
- Comment on work items by themselves. (You click **Send as comment** and see the text first.)
- Change other projects. (They may only *read* them.)
- Change the **PAL database** (it is read only). If a fix needs it, the bee writes a request for the DB team.
- Work on UAT or PROD. We only work in **DEV**. From UAT or PROD the bees may only ask you for logs, config files and URLs.
- Ask you to change Claude Code's permissions.

Your Azure DevOps token is stored **encrypted** with your Windows login.

---

## 14. Settings you may want to change

Open **Settings** in the left menu. Type in **Find a setting** to search.

| Setting | Where | What it does |
|---|---|---|
| **Mode** | Bees and limits → Auto Mode | **Manual**: bees stop after every step (safest). **Semi-auto**: they stop at the important points (the plan). **Full auto**: they stop only when the work is ready. |
| **Usage limits** | Bees and limits | Money limit per task and per day. |
| **Working hours** | Bees and limits | When the bees may work. |
| **Theme** | General → Appearance | **Light** or **Dark**, and colours: Honey, Sky, Ocean, Forest and more. |
| **Notifications** | General → Notifications | Switch Windows notifications on or off. |
| **Spelling** | General → Typing | Spell check and autocorrect in the text boxes. |
| **Health check** | Health check | Tests that Claude, Git, TFS and your folders work. **Test my setup** tries everything once. |
| **Back up my setup** | Data and storage | Saves your bees, rules and settings in one file (never your password). |

---

## 15. Keyboard shortcuts

| Keys | What they do |
|---|---|
| **Ctrl+N** | New cell |
| **Ctrl+K** | Find a task |
| **Ctrl+1 … Ctrl+7** | Go to a page (1 = Hive, 2 = Inbox …) |
| **Ctrl+B** | Hide or show the left menu |
| **Ctrl+Enter** | Send |
| **Ctrl+.** | Next task waiting for you |
| **↑** (in an empty box) | Edit your last message |
| **L** | Do the open task later |
| **Delete** | Delete the open task |
| **Esc** | Close a window |

---

## 16. Tips for good results

1. **One task, one thing.** "Fix the login error for emails with capital letters" works better than "fix the login module".
2. **Give the evidence.** Error message, screenshot, log file, the screen where it happens.
3. **Say what you can't do.** For example "we can't lock the users table" or "no access to UAT". The bees follow it for that task.
4. **Read the plan before approving.** It is much cheaper to change a plan than to change code.
5. **Ask "why?"** in the chat when something is not clear.
6. **Always build and test yourself** before you check in.
7. **Save what the bees learned.** At the end of a task, AutoHive may offer to save facts the bees learned about your project. Click **Save … to the project**: every later task reads them.

---

## 17. Problems and what to do

| Problem | What to do |
|---|---|
| **Nothing happens after I add a task** | The hive may be **paused**. Click **Wake the hive** on the Hive page. Also check that you are inside your **working hours** (Settings). |
| **"Usage limit reached"** | The task used its money limit. Click **Allow $3 more** to continue, or make the task smaller. |
| **"Interrupted when the PC slept"** | Click **Continue**. The bee carries on where it stopped. |
| **"File is read-only"** (TFVC) | Click **Check out and retry**. |
| **"Waiting for the project folder"** | Another task is using the same folder. It starts when that task is marked done. |
| **"Git not found"** | Install **Git for Windows**, then click **Check again**. |
| **The bee doesn't understand** | Write to it in the chat, or **Redo this step** with a clearer note. |
| **No notifications** | Settings → General → Notifications. Then run **Test my setup** (Settings → Health check). |
| **Something else is wrong** | Settings → **Health check** → **Full check**. Then Settings → About → **Details** → **Copy details**, and send it to whoever helps you. |

---

*AutoHive © 2026 Surya Prakash J. All rights reserved.*
