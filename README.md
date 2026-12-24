# AutoHive

A desktop app that runs a team of AI developer **bees** on your projects. It picks up work items you tag in Azure Boards, and the bees plan, code, test and review them. You get a pull request to approve.

- **Queen**: the loop (plain code, no AI). Picks up work, passes each task from bee to bee, stops where you must decide, retries within limits, and opens the pull request.
- **Bees**: Triage → Planner → Coder → Tester → Reviewer → Reporter. Each one is a role, instructions, tools, a model and limits, and you can edit all of it.
- **Cell**: one task. **Honey**: a finished pull request. **Beekeeper**: you.

Version 0.10.3. Works with Git and TFVC (pure TFS) projects, Azure DevOps cloud and Azure DevOps Server (TFS), including several collections on one server.

## Running it

**Easiest:** copy `AutoHive-0.10.3-portable.exe` anywhere you can write to and double-click it. It needs no installer and no admin rights.

The first start walks you through four steps:
1. **Data folder**: where the database, logs, the bees' work folders and backups live. Use a local folder such as `D:\AutoHive-Data`, not a network drive or a OneDrive folder.
2. **Claude Code**: AutoHive finds the `claude` command already on your PC and uses your current login. It adds no connection of its own.
3. **Azure DevOps**: connect once to your company server (e.g. `https://tfs.company.com/tfs`; any collection link works too) or cloud organisation, signed in with your Windows login, your Git login or a personal access token. Each project then picks its own collection, so projects in different collections share one connection.
4. **First project**: the repository folder on your PC. AutoHive works out how to build and test it (.NET, Angular/Node, Java Maven/Gradle, Python, Go).

The hive starts **paused** and in **Manual** mode. Wake it on the Hive screen.

### What the PC needs
- Windows 10 or 11
- Claude Code, installed and signed in (`claude --version` works in a terminal)
- Git
- The project's own build tools (for example the .NET SDK and Node.js). Without them the bees can still plan and review, but they can't build or test.

## The Lead bee (how the bees work)

From 0.8 a task is done by the **Lead bee**: one Claude Code conversation that sees the task through, step by step, like one developer from start to finish:

1. **Understand** (bug or requirement, which files; this was Triage)
2. **Investigate** (bugs only: quick look first, checks only when needed)
3. **Plan** (options only when there is a real choice)
4. **Code** (the only step that can change files)
5. **Build and test**

Then the **Reviewer** checks the work with fresh eyes (its own conversation), and the **Reporter** writes the summary. The Lead reads the code once and remembers everything, so tasks are faster and cost less, and nothing is lost between steps. Your decisions stay where they were (root cause, Fix it, plan approval, and in Manual mode an OK after each step), and the steps before Code can only read. If the Reviewer asks for changes, they go back to the Lead's conversation.

Each step uses the instructions of the bee it replaces (Triage, Investigator, Planner, Coder, Tester), so editing those bees still shapes the work. Your own bees run after the Lead, before the Reviewer. The task story shows each step (“Lead bee · Plan”) with **how long it took and how long it waited for you**; the task header shows the totals.

**Bees page → How the bees work**: **Lead bee** (default) or **Separate bees** (as before 0.8: each bee its own conversation). A task keeps the way it started with.

### What each bee may do

Every bee is told exactly what it can and cannot do: reading steps cannot change files; the Coder can change files in the project folder and run only the project's build and test commands; no bee can delete files or run anything else. They never ask you to change permissions or Claude Code's mode (AutoHive sets these on purpose, for your IT rules). If the same tool is refused twice, the step stops early with a one-line reason, so it cannot use up your usage limit.

- **Extra files** (a validation script, a script for the DB team) go in the task's own AutoHive folder or the answer, never in a new folder in your project. A file a bee created in the project by mistake is removed by AutoHive (only files that bee created in that task).
- **Your project's CLAUDE.md** (Claude Code reads it by itself) is shown in Projects → Edit. The bees follow its coding guidance; AutoHive's rules come first on where files go and permissions.
- **Read-only files** (TFVC server workspace): before the first edit, AutoHive warns if files in the plan are read-only; if an edit fails on one, the task says “AllCSCController.cs is read-only” with **Check out and retry** (tf checkout, nothing checked in).
- **Send to the Coder**: ask a reading step for a change in the chat and it offers **Send to the Coder**: your words go to the step that changes code.

### Every stop has a one-line reason

A stuck task shows one line, why and the one thing to do, with its button next to it: “Usage limit reached ($3.43 of $3) · Allow $3 more”, “Interrupted when the PC slept · Continue”, “AllCSCController.cs is read-only · Check out and retry”. The full explanation is folded under **Details**. The same line shows in the Inbox list, the task, the notification and the hexagon.

### Sleep and restart

If AutoHive closes or the PC sleeps while a bee works, the task shows **Interrupted… · Continue**, and Continue carries on **in the same conversation** (the bee sees what it already did; files it changed are still there). It never counts as a failed try. Time asleep does not count towards a bee's time limit. In Semi-auto and Full auto it carries on by itself.

## Choose bees for a task

New cell, From Boards and each project (Projects → Edit → **New tasks use**) let you choose: **All the bees**, or **Choose bees** with quick picks (*Plan only*, *Plan then code*, *Code then test*, *Code, test and review*) or your own ticks. One line says what will happen ("The Planner plans, waits for your OK, then the Coder changes the files. Nothing is tested."). In Lead mode the chosen bees work as one conversation, like the Lead; the Reviewer always looks with fresh eyes. A task whose bees only read (Plan only, a review) never waits for the project folder. Automatic pick-up uses the project's choice too.

**A rough guide** shows before you start, from your own past tasks with the same bees: "usually 6–9 min, about $0.80" (shown once there are 3 similar tasks).

## Continue with another bee

When a task's work is ready, **Continue with…** gives it to another bee next (the usual one is picked: after the Planner, the Coder), with a note ("use option 2"). Same task, same folder, and in Lead mode the same conversation. On a finished task it makes a follow-up task that keeps the conversation and the earlier answers.

## Edit and resend, Redo a step

- **Edit** on your message in the chat (or **↑** in the empty chat box) changes it and sends it again, like Claude. The bee's replies after it are removed and any files they changed are put back; it asks once first ("This removes 1 reply and undoes 1 file change"). Only messages in the step the task is at can be edited; if the bee is working, it stops first. The earlier wording stays readable.
- **Redo this step…** in a task's story runs a step again with your note. Its answer and the later steps are set aside (still readable, marked) and files they changed are put back; earlier steps are kept.
- AutoHive keeps a copy of the bee's conversation before each turn, so after an edit or a redo the bee really forgets what came after. If that is not possible on your PC (Test my setup tells you), the bee is told the old message no longer counts.
- After a redo with a note (or Request changes), AutoHive offers **Make this a rule**: your note reworded, for this project or all, this bee or all.

## Ask about a task, and Why?

In History, a finished task has **Ask about this task**: the bee that did it answers from its own conversation, read-only. In View changes, each changed block has **Why?**. If the conversation is gone, it answers from the saved answers and says so.

## Copy for the team

- **Copy for work item** on a plan: formatted, to paste into the work item's Discussion (AutoHive never comments itself).
- **Check-in comment** when the changes are ready: "#226310 Reminder mail crash: … (ReminderService.cs)", editable, with a per-project format (`{id} {title} {summary} {files}`). AutoHive never checks in.
- **Copy my stand-up** on the Hive page: yesterday (Monday covers Friday), today, and what you wait on (DB team, config change, check-outs). Nothing is sent anywhere.

## Logs and configs

Both are looked at on your PC, without Claude.
- **Logs** (.log, or text that looks like a log): AutoHive finds .NET exceptions with their stack traces, ERROR/FATAL lines and HTTP 5xx, grouped by kind and place: "3 errors of 2 kinds, first at 00:31:29: SqlException in NotificationRepository". **Show errors** lists them, with **Open the log at line N**. The bees read this list first and open the full log only if needed. In New cell, "When did it happen?" puts the errors near that time first.
- **Configs** from another environment (web.UAT.config, appsettings.Production.json…): the environment is taken from the name or chosen (QA, UAT, Pre-prod, PROD, Other), and compared with the project's DEV config. **Show differences** lists only what differs; two environments are also compared with each other. Passwords, keys and connection string credentials show only as "different". If the cause is a config value, the bee writes a **config change request** with an email draft for the team that runs that environment; nothing is changed or sent.

## Back up and share your setup

Settings → Data and storage → **Back up my setup** saves one `.autohive` file: bees, rules (yours and changes to built-in ones), templates, My words and settings. Never in it: your token or any password, project folders, tasks, history or logs. **Restore or import** shows what is in it and lets you replace, add alongside or skip each part; changes to built-in rules are shown before you import, and what AutoHive enforces in its own code never changes. Rules for a project you do not have yet join it when you add a project with that name. A backup is also made by itself before an upgrade (the last 3, in `setup-backups`).

## Test my setup

Settings → Health check → **Test my setup** tries on your PC: Claude carrying on a conversation (two tiny Haiku turns), taking a conversation back (for Edit and Redo), tf.exe (read-only), a test notification ("Did you see it?"), the spell checker, opening a file at a line, Git, Azure DevOps and disk space. The result is kept in About → Details.

## Giving work to the bees

Set for each project (Projects → Edit → How work reaches the bees):

| Mode | What happens |
|---|---|
| **Only when I send it** (default) | Hive → **+ From Boards** lists your open work items, so you tick what the bees should take. Or **+ New cell**, where you type a work item number and press **Fetch** |
| Everything assigned to me | New open work items assigned to you are picked up automatically |
| Work items with a tag | Open work items carrying a tag, for example `autohive` |
| A saved query | Open work items returned by one of your saved Boards queries |

### The New cell window

- **Start from a template:** pick a saved task (title, description, kind and bee) to fill the window. **Save as template** keeps the current one under a name; **Delete** removes the selected template. Three come with AutoHive: a SQL timeout investigation, a review of your pending changes, and an Excel/PDF export bug.

- **Sync line:** after you pick a project you see when it was last synced (red if that failed), a **Sync now** button, and **Sync before this task starts** (starts with the project's setting; untick it for this task only).
- **Who does this task?** **All the bees** (the normal line) or **One bee**: pick any switched-on bee, including your own, and it does the whole task alone with only its own tools. A bee that edits leaves its changes in your folder as usual; a bee that only reads (Planner, Reviewer, Investigator…) gives you its answer and changes nothing.
- **Kind of task:** let Triage decide, or say it's a **bug** (investigated first, see below) or a **new requirement or change**. A work item of type Bug is always treated as a bug.

On the Bees page, each bee is either **Joins every task** (for every task, bugs only, or requirements only) or **Only when I pick it**: such a bee never joins the normal line and only works when you give it a task.

## Bugs: start quick, go deeper only when needed

For bugs, the **Investigator** bee finds the cause before anyone changes code, like a senior developer. It changes no files and never runs anything against a database; you do.

1. **A quick look first.** It reads the error message, the stack trace and screenshots, then the code they point to (following calls into other projects, see below).
2. **It decides how hard the bug is** from what it found, not from the title, and shows it on the task with its reason:
   - **Simple:** the code shows the cause (an overflow, a null, a wrong type, a missing check, UI text or layout). It gives the cause with file and line, the exact fix and how to verify it. No database checks, no list of options. In Manual mode you click **Fix it**; in Semi-auto and Full auto the Coder starts straight away. The Planner and the Tester are skipped: the Coder makes that fix, builds and runs the tests near it, and the Reviewer checks it.
   - **Medium:** a likely cause that needs one confirmation: at most one or two checks, then the fix.
   - **Complex** (no error, only slowness or a timeout; only in UAT/PROD or only sometimes; depends on data volume; several services): the full investigation in rounds. Possible causes, **checks** for you as cards in the Inbox (the query or steps with **Copy**, where: **DEV · you run it**, **UAT/PROD · a log, config file or URL you can send**, **DEV · logs**; what it proves; a box to paste the result or skip it), then **Send results**, more rounds if needed, or **Conclude with what you have**. When the cause is confirmed it stops for **your decision**: **Propose a fix** (the Planner proposes the smallest fix), **Finish: no code change**, **Investigate further**, or **This is simple, just fix it**.
3. If what it finds is not what it expected, it moves the bug up a level and says why. It never adds checks just to look thorough.

**You can always choose:** **How deep?** in New cell (Let the bees decide / Quick fix / Full investigation), and **This is simple, just fix it** or **Investigate fully** on a running task.

Scripts that write or lock are marked DEV only and use BEGIN TRAN … ROLLBACK, a lock timeout and temporary copies of shared tables.

**Limits for this task:** what you tell the bees in a task (“we can’t lock the users table”, “no access to UAT”) is listed at the top of the conversation and followed for that task only. Edit or remove them there, or click **Save as rule** to keep one for good.

## One view for a task (0.10)

A task looks the same on the Hive, the Inbox and History:

- **At the top:** its status, title and the steps as small pills (✓ done with the time, ● now, with how long it has waited for you, ○ still to come). Click a step to read everything about it (every round, your decisions, Redo this step).
- **In the middle:** one conversation, like a Claude chat. The task as you gave it, each bee's answer labelled like *Lead bee · Plan*, your messages on the right (with Edit), and your decisions as lines across.
- **At the bottom, pinned:** the decision bar. It says exactly what you decide, e.g. *Approving: Plan (updated after your chat) · Option A · goes to the Code step with your 2 chat messages*, with the buttons for that state and one box to write in. Next waiting → (Ctrl+.) opens the next task that waits for you. On small windows the bar sits at the end of the conversation.

On the Hive, clicking a waiting hexagon shows its decision right there. The Inbox has four groups: **Waiting for you**, **Bees working on your reply** (greyed, so you can follow it), **Ready for your review** and **Later**.

### Answers like a Claude chat

Bees answer short first, with the full detail folded under **Details**. They reuse what is already there (existing marks, buttons, procedures) and take the simplest approach first, and they say so clearly before anything would overwrite saved data. Asked where the changes go, they list every file with its path, by layer (UI, API, database), what stays untouched, and the build and deploy order.

### UI sketches

When a picture helps, a bee can add a **UI sketch** to its answer. It is shown safely: no internet, nothing loaded from outside, scripts only inside the sketch. Buttons: Open full size, Open in browser, Save as image. Sketches live in the task's own folder in AutoHive's data, never in your project.

### Chat and the answer, connected

When a chat reply gives a new version of the plan (or root cause, or fix), it replaces the answer and says so: **Updated the plan after your chat**. **What changed** shows the old and new side by side; the old one stays readable and **Use this version** makes it the answer again. If you talked with the bee but its plan was not rewritten, the bar offers **Update the plan with what we agreed**; approving also sends your chat messages along.

## Remove, delete, later (0.10)

Every task, at every stage, has a ⋯ menu at the top right:

- **Remove from the hive:** a working bee is stopped first (AutoHive asks). The task keeps its conversation and work and waits in History under **Removed**; **Restore** puts it back exactly where it was. A finished task is only taken off the Hive page.
- **Delete for good** (key: Delete): one confirmation, then Undo for 10 seconds. Deletes the record, the conversation, the bees' answers, attachments, sketches and logs. Never your project folder, and nothing on TFS or the server. If the bees' changes are still in your folder, it says so (with View changes): deleting the task does not undo them. An AutoHive branch (separate mode, on this PC only) is deleted only if you tick the box. In History, tick several tasks to delete or restore them together.
- **Do it later** (key: L): later today, tomorrow morning, next working day, a date and time, or until you bring it back, with a note. A working bee stops now (it keeps its conversation; no try is used) or finishes its step first. While it waits it does not count toward your limits; it shows as a grey hexagon with a clock and in the Inbox's Later group. It comes back exactly where it was, with a notification, and shows in the morning summary and your stand-up. If the bees' changes are in your folder, AutoHive offers Shelve; it never shelves by itself.
- **Stop** (while the bees work): the bee stops and the task waits for you, with Continue (and a hint if you like) or I will take it from here.

## Talk to the bees, like a Claude chat

Every task has a box to write to the bees in its decision bar (on the Hive, the Inbox and History). Write at any time, not only when a bee asks: “why do you think that?”, “that table is fine, look at the scheduler”, or attach a log or a screenshot.

- **Waiting for you** (an OK, a root cause, a plan, review): the bee you were talking with answers in the chat, then the task waits as before. If what you say changes its answer, it gives the updated root cause, fix or plan.
- **Working:** your message goes in the bee's next turn.
- **A question:** your message is the answer, and the bee carries on.

Each bee keeps **one Claude Code conversation per task**, like a chat: the next turn carries on where it left off, so it remembers every file it read, its reasoning and everything you said, and only what is new is sent. These conversations are kept by Claude Code itself on your PC (in its own folder), exactly as when you use Claude yourself. If one is gone, the bee starts a new one with the whole task.

The bees work things out themselves first (code, config, connected projects) and ask only what they cannot find, in plain words, with why it matters.

## Other projects (calls between services)

A bug often crosses into another project: TaskScheduler calls the TaskTrack API, for example. The bees can read that project too, **read only**: a check refuses any edit outside the task's own folder, and the bees are told so.

- **Your AutoHive projects:** a bee reads them straight away when it follows a call there. The task shows what it read (“Also read: TaskTrack - DEV_Feature_Office (3 files)”).
- **Connected projects** (Projects → Edit → Connected projects): say how they fit together (Calls its API, Shares a database, Uses it as a library). Any folder on your PC can be connected too.
- **Anything else:** the bee asks, like Claude's permission prompt: “The Investigator wants to read **TaskTrack.Api**, to see what the notification API does with the POST.” AutoHive suggests the folder from your projects, your Visual Studio TFVC workspaces and the folders next to your projects; choose one (or **Choose another folder…**) and click **Allow for this task**, **Always allow** (connects it to the project) or **Deny** (the bee carries on and writes what it could not see as an assumption). The request shows in the Inbox, in the chat and as a notification.
- Settings → **Other projects** → *Ask before a bee reads another project* asks every time, even for your own projects.

The bees get the real folder paths (AutoHive's project names are labels, not folders), and are taught that an HttpClient call, a base URL in appsettings or web.config, a WCF client, a linked server or a queue leads to another service.

## Rules

The **Rules** page has two tabs:

- **By project:** pick a project on the left to see every rule its bees follow. Built-in rules have **Edit** (with the wording check), **Off for this project**, **Delete** and, once edited, **Restore original**; deleted ones come back from **Show deleted built-in rules**. For your rules: **Edit**, **Off for this project** (the rule stays on elsewhere), and **Remove from this project** for rules you assigned. **+ Assign an existing rule** adds a rule you made for other projects; **+ New rule for this project** makes one for this project only.
- **All rules:** your whole rule library, with the projects that use each rule, an on/off switch, Edit and Delete (it asks first when projects still use the rule).

**Clear wording:** when you save a new or changed rule (or **Save as rule** from a task), a quick Claude model suggests a clear wording that keeps your meaning and every name. You see **What you typed** next to **Suggested wording** (which you can edit) and choose **Save suggested** or **Keep mine**. Existing rules have **Improve wording** in Edit. If Claude cannot answer, your words are saved as typed.

In **Projects → Edit**, *Rules for this project* lists the same rules read-only, with **Manage rules →** to jump to that project on the Rules page.

The rules themselves:

- **Built-in** (on unless you change or delete them; deleting one that AutoHive also enforces in its code, like never checking in, changes what the bees are told, not what they may do): **we work only in DEV**: code, stored procedures, queries and scripts move DEV → QA → UAT → PROD, so they are the same everywhere; from UAT or PROD the bees may ask you only for logs, config files and URLs (a dedicated team runs those), and whichever environment a bug is found in, it is fixed in DEV. Bees never check in, merge or deploy; never send emails or comment on work items; other projects are read only; and for every TFVC project, **the PAL database is read only**. If a fix needs PAL (an index, say), the bee writes it as a **request for the DB team**: the script, the script to undo it, and an email draft. The email has no To; **Open in Outlook** opens it for you to address and send yourself. AutoHive never changes PAL and never sends anything.
- **Your rules:** plain sentences, for all projects, only TFVC or Git projects, or the projects you tick, and for all bees or only some. Switch them on and off. Every bee gets the rules that apply to it, the **Reviewer** sends work back if a rule is broken, and a bee stops and asks you if a task asks for something a rule forbids.

TFVC project cards and the project editor show 🔒 *PAL database: read only*; Settings lists it under “Always on, in every mode”.

## Where the bees work

Set for each project (Projects → Edit → Where the bees work):

| | Directly in this folder | In their own branch (Git only) |
|---|---|---|
| Where | Your project folder, like using Claude Code yourself | A separate git worktree in the data folder, on branch `autohive/<id>-<title>` |
| Result | Changes in your folder (pending changes in TFVC) | A pushed branch and a pull request |
| You then | Review, undo what you don't want, then check in or commit, and merge (e.g. with Smart Merge) | Review and merge the pull request |
| Default for | TFVC and plain folders | Git repositories |

**Branches (Git):** in direct mode, choose the **Working branch**. The bees work on it in your folder, and if your folder is on another branch the task waits and tells you; AutoHive never switches branches. In branch mode, choose the **Base branch** (your own working branch works too, once pushed); the bees start from it and their pull request goes back into it.

**Directly in this folder** takes a *snapshot* first, kept in the data folder (`snapshots/`); nothing is added to your project folder. That lets AutoHive show exactly what the bees changed, separate from your own earlier edits, and undo it. Only one task at a time changes the same folder.

**Plan ahead** (Projects → Edit, on by default for direct mode): while one task owns the folder, the next task's Triage and Planner bees already run. They only read the code and change nothing. The task then shows **Planned, waiting** with its plan ready to read. When you mark the open task **Done**, the planned task gets the latest code (if that option is on), takes its own snapshot and starts coding, so its changes stay apart from the first task's. Only one task per folder plans ahead at a time; the others wait in line. A plan made ahead was based on the code before the first task was checked in: if that task touched the same pages, check the plan before approving it. In Semi-auto and Manual you approve the plan as usual, and can do so while the first task is still open; coding still waits for the folder.

**Server workspaces (TFVC).** A local workspace (the default since Visual Studio 2012) works as it is. In a **server workspace** files are read-only until checked out, so before a bee edits a file AutoHive runs `tf checkout` on just that file (through a Claude Code hook, with PowerShell), and after the bee runs `tf add` for the files it created. The files then show as pending changes in Visual Studio, as if you had edited them. Nothing is checked in. The project editor says when a folder is a server workspace.

## Reviewing changes

Each file in View changes has **Open in Visual Studio** (in the Visual Studio you have open, at the first changed line) and **Open in VS Code** when it is installed; otherwise **Open** with its usual program.

**View changes** (Hive) or **Review changes** (Inbox) opens the compare window:
- Every changed file, marked as added, changed or deleted, with line counts
- Each task shows **only its own changes**. When a direct-mode task closes, AutoHive records the folder, so later tasks never show up in it. Finished tasks are read-only.
- A **side by side** or **inline** comparison of the old and new file, with unchanged lines folded away
- **Undo**: tick one file, several files, or **Select all**, then **Undo selected**. In direct mode the files go back to how they were before the bees started. In branch mode the undo is a commit, and an open pull request is updated
- **Comments on lines**: click a line number to write a comment on that line, like a review in Visual Studio. Each file shows how many comments it has. **Send N comments to the Coder** sends them all at once (file, line and your words); the Coder makes the changes and the task comes back for your review.

### Shelve for review (TFVC)

To have your lead review the bees' changes in Visual Studio before anything is checked in, click **Shelve for review** on a finished task. AutoHive asks for the shelveset name and a comment (both filled in for you), then runs `tf shelve` for the bees' files only. Your folder stays exactly as it is, and nothing is checked in. Your lead opens it in Visual Studio (Pending Changes → Actions → Find Shelvesets). AutoHive never shelves on its own: only when you click the button.

## Attachments

Attached pictures show as thumbnails; every file opens in a preview inside AutoHive (pictures, PDFs in a PDF viewer, Markdown formatted, the text of Word documents as the bees read it, plain text). **Open with Windows** opens the original. This works before you add the task too.

Give the bees screenshots, PDFs, Word documents, Markdown or text files: **Add files…**, drop files on the box, or paste a screenshot (Ctrl+V). This works in **+ New cell** and in every Inbox reply box (answers, hints, change requests). A work item's own attachments and the pictures pasted into its description or repro steps come along by themselves (Fetch and From Boards). Files are kept in `cells/<id>/attachments/`, and each bee is told where they are. Claude Code reads images and PDFs itself, and AutoHive extracts the text of Word documents for it. Up to 25 MB a file.

## Keeping up to date with the server

- **Sync before each new task** (on by default, for each project, and changeable per task in New cell): TFVC runs Get Latest with Visual Studio's `tf.exe` (if it's not found, AutoHive uses your folder as it is). Git in direct mode pulls your working branch, but only when nothing is uncommitted. Git with its own branch fetches.
- **Sync** (on each project in Projects, on an open task in the Hive, and in New cell) does the same at any time.

### Your own edits stay yours

While a task is open you can keep working in the same folder: edit in Visual Studio, use Claude there, check in, or Get Latest. **View changes** shows only what the bees wrote. AutoHive knows which files a bee wrote from Claude Code's own record of its edits; every other change in the folder (yours, or your team's from Get Latest) becomes part of the task's starting point. If you edit a file the bees also changed, your lines are kept apart from theirs, and **Undo** takes out only the bees' lines. Only when you and the bees changed the very same lines does your edit show together with theirs.

### Sync while a task is open

Your team keeps checking in while the bees work. Click **Sync** and AutoHive:

1. sets the bees' changes aside (kept safe in a snapshot in the data folder),
2. gets the latest, exactly as Visual Studio would,
3. puts the bees' changes back on top. Files only one side changed come back as they are; files both changed are combined line by line, like a Git merge.

Before it starts you choose what happens where **your team and the bees changed the same lines**: *Let me choose* (recommended), *Keep my team's version*, or *Keep the bees' version*.

With *Let me choose*, each such file appears under **View changes → Conflicts**. For every conflicting block you pick **Take left** (your team's), **Take right** (the bees') or **Take both**, or use **Take all left / Take all right**, then **Merge selected**. For a file one side deleted, you keep one whole version. Until you choose, the file keeps your team's version, the bees' version stays safe, and the task waits (it can't be marked done with conflicts open). Files that are not UTF-8 are merged byte for byte, so old encodings stay intact.

After a sync, **View changes** still shows only the bees' work: your team's changes count as the new starting point. If AutoHive closes in the middle of a sync, it puts the bees' changes back the next time it starts.

Get Latest in Visual Studio is fine too; AutoHive's **Sync** adds the merge with the bees' changes and the conflict choices.

### Git sign-in

For an on-premises Azure DevOps Server, AutoHive asks git to sign in with your Windows login first, as Visual Studio does, so no sign-in window has to pop up. Newer Git versions switch Windows (NTLM) sign-in off unless the server is trusted, so AutoHive trusts your TFS server, and only that server, for its own git commands (your Git settings are not changed). If you connected with a personal access token, git uses that token for that server too. If git still says "User cancelled dialog" or "could not read username", pull once in Visual Studio or Git Bash so Windows remembers your sign-in, or switch Connections to a personal access token.

### How AutoHive recognises a TFVC folder

It checks Visual Studio's own list of workspaces on your PC (`%LOCALAPPDATA%\Microsoft\Team Foundation\<version>\Cache\VersionControl.config`), then a `$tf` or `.tf` folder above the project folder, read-only files (a server workspace), and finally `tf workfold`. The project editor shows how it was found. If none of these work, tick **This is a TFVC workspace** in the editor. Projects saved as plain folders are checked again on Sync and when you open them in the editor.

## Comments on work items

AutoHive **never writes on a work item by itself**. In the Inbox, **Send as comment** opens the text first (a bee's question, the plan, a note or the pull request link). You edit it, then click **Send comment**. It's posted under your name and visible to everyone who opens the work item.

## How a task flows

1. Work reaches the bees (above).
2. AutoHive prepares the work place: a snapshot of your folder, or a new branch and worktree.
3. The Lead bee (or each bee) runs through Claude Code in headless mode (`claude -p`), with only the tools its step is allowed. Only the Code and test steps (or the Coder and Tester) may edit code and run the project's build, test and lint commands. Everything else is read-only.
4. The bees' answers are saved as Markdown in `cells/<id>/` in the data folder (each run keeps its own answer). The Planner's approaches show up as cards in the Inbox. In the Hive and History, click any bee in a task's story to see its whole answer (every round), the options with **the one you chose**, your answers and notes, and the rules it was given.
5. Honey: in direct mode, the changes wait in your folder for you. In branch mode, AutoHive commits, pushes and opens the pull request. **It never checks in, merges or deploys, and never comments on its own.**

## What the bees learn

When a task finishes, the bees may list facts worth remembering about the project (a linked server, where the logs are, a timeout default). The task shows **Save what we learned?** with a tick box for each; **Save N to the project** keeps the ticked ones, **Not now** skips them. Every bee reads a project's saved facts before it starts. See, add, edit or delete them in **Projects → Edit → What the bees know about this project**.

## Related past tasks

When a new task mentions the same procedures, files or classes as an earlier task in the same project, the task shows **Related past tasks** (click one to open it in History), and the bees are told what those tasks found and changed.

## History search

The search box in History finds tasks by work item number, title, file, procedure or any word in the bees' answers. Every word you type must match.

## Task summary (PDF)

**Download PDF** on a task (Hive or History) gives a one- or two-page summary anyone can read. For a bug: the bug, root cause, how it was confirmed, solution, testing, still to check. For a requirement: the requirement, options considered, chosen approach, solution, testing. It adds the work item, project, dates, your decisions and the files changed. The first time, a quick Claude model (Haiku) writes it from the bees' saved work (you can read it first, or have it written again); after that it is kept. The PDF is made offline inside AutoHive. The cost is left out unless you tick **Include the Claude usage cost**.

## Modes (Settings → Auto Mode)

| Mode | Stops for you |
|---|---|
| Manual (default) | After every bee, and before pushing |
| Semi-auto | After bees marked "stop and ask me" (the Planner), and before pushing, if those gates are ticked |
| Full auto | Never, until the pull request is ready |

These always apply: daily cell limit, bees at once, optional daily usage limit (USD), **usage limit per task** (USD, $3 by default), working hours, try limits, and **Emergency stop**.

When a task reaches its usage limit, the bee is stopped right then, even in the middle of its step (since 0.10.2; before, the limit was only checked between steps, so one step could go far past it). The task waits in the Inbox and the bee keeps its conversation: **Allow $X more** lets it carry on where it stopped; change the default in Settings → Auto Mode. The daily usage limit works the same way. AutoHive estimates a running step's usage from the tokens Claude Code reports and corrects the estimate from Claude Code's real totals after each step.

**Why one task can cost a lot:** the usage grows with how much the bees read. A task like "analyse the whole project" makes them read thousands of files, which can be $20 or more in one step; New cell warns when a task asks for that. One module, one screen or one flow costs far less. The amounts are what Claude Code reports: with an API key they are billed; when Claude Code is signed in with a Claude plan, they are what the same work would cost at API prices, and count toward your plan's usage limits.

## Notifications

When a task needs you (an approval, a question, checks to run, a decision, a request to read another project, or changes ready to review), Windows shows a notification titled with the work item and task, in plain words (“Root cause found. Choose what to do next.”). Click it to open that task. AutoHive adds an **AutoHive** shortcut to your Start Menu (for your Windows user, no admin rights), so notifications show “AutoHive” and its icon, and you can start AutoHive from the Start Menu; if the .exe moves, the shortcut follows on the next start. Switch them off in Settings → General → Notifications.

**Morning summary** (Semi-auto and Full auto): when you come back after 6 hours or more (AutoHive starts, the PC wakes or you unlock it), one notification says what happened since you last looked: “Since yesterday 19:40: 2 tasks ready for review, 1 question or OK for you · $4.10 used”. Click it for the Inbox. Settings → General → Notifications.

## Health check

Settings → **Health check** shows whether everything AutoHive needs is working: Claude Code, Visual Studio's `tf.exe` (for TFVC projects), Git, each project folder, Azure DevOps and free disk space. **Check again** runs the quick checks; **Full check** also tests the Claude sign-in, Git sign-in to each repository, and Azure DevOps. Before every task, AutoHive checks the project folder, Claude and disk space, and stops with a clear message instead of failing halfway.

## Settings

Settings has a menu on the left (tabs on a narrow window), one section at a time, and **Find a setting** (type “limit” or “theme”, press Enter):

- **Bees and limits**: Auto Mode, usage limits, cells per day, bees at once, working hours, Other projects.
- **Connections**: Claude Code, Azure DevOps (optional: only for work items and pull requests), **Git** (where it was found; a Git command for a portable Git).
- **Health check** (a red dot here and on Settings when something is wrong).
- **Data and storage**: data folder, storage and clean-up.
- **General**: Notifications, **Typing**, Appearance (one line; **Change** opens it).
- **About**: version and build date, what's new, keyboard shortcuts, and **Details** with **Copy details** and **Open log folder** for when something goes wrong.

### Git is needed

AutoHive uses Git privately, in its own data folder, to record your project folder before the bees work (that is how it shows and undoes only their changes), for every project, also TFVC and plain folders. Git needs installing, not a sign-in. If Git is not found, a banner says so with **Install Git for Windows** and **Check again**, and new tasks wait until Git is there. AutoHive also finds Git for Windows installed without admin rights, and Settings → Connections → Git command takes a portable Git.

### Typing

Every text box has spelling help from Windows' own checker: a red underline, and right-click for suggestions, **Add to dictionary**, Cut, Copy, Paste and Select all. **Autocorrect as I type** fixes clear typos when you finish a word (“chnge” → “change”); **Ctrl+Z** straight after puts your word back and stops it being corrected. It never touches code-like words (GetNotificationUser, CO_Users, MAOPX), words with digits, dots or slashes, text in backticks, or boxes with paths and commands. Settings → General → Typing: both switches, and **My words**.

### Keyboard shortcuts

**Ctrl+N** new cell · **Ctrl+K** find a task · **Ctrl+1…7** the pages · **Ctrl+B** hide or show the sidebar · **Ctrl+Enter** send · **↑** in an empty chat box edits your last message · **Esc** close a window. Shortcuts other than Ctrl+B, Ctrl+Enter and Esc never fire while you type in a text box.

### Usage this week

Under the Hive title: “This week: 9 tasks · $14.20 · average 6 min a task (bees working), 22 min waiting for you”. Click it for each day, each project, and Lead bee compared with separate bees. Nothing is sent anywhere.

## Appearance

Settings → General → **Appearance**: **Light**, **Dark** or **Match Windows**, and a colour theme: **Honey** (black and yellow), **Sky** (white and sky blue), **Ocean**, **Forest**, **Teal**, **Graphite** and **Navy & Silver**. Only the colours change; green, orange and red keep their meaning in every theme, and the logo follows the theme colour.

The sidebar hides with **«** (or **Ctrl+B**) and comes back with **»**. Hidden, it still shows the page icons, the Inbox count, and the Hive and Azure DevOps status, and pointing at an icon (or moving to it with Tab) shows a label in the theme's colours with more detail (“Inbox · 2 waiting for you · Ctrl+2”). Click the logo or the version at the bottom for About. Without Azure DevOps the sidebar says “Azure DevOps: not used”. AutoHive remembers your choice. On a narrow window the sidebar shows icons only by itself.

## Safety

- Bees never push, merge, deploy or call Azure DevOps. Only the Queen does, after your approvals.
- Bees run with Claude Code `--permission-mode dontAsk` and an explicit `--allowedTools` list. Anything not on the list is refused.
- A personal access token is stored encrypted with your Windows login (Electron `safeStorage`, which uses DPAPI).
- AutoHive talks to Azure DevOps through Electron's network stack, so it follows the Windows proxy settings.

## Data folder

```
AutoHive-Data\
  autohive.db      the hive's memory (SQLite, saved atomically)
  backups\         one copy per day, last 7 kept
  cells\<id>\      task.md and each bee's output
  logs\            every bee run, as Claude Code stream JSON
  snapshots\       private snapshots of project folders (direct mode)
  worktrees\       the bees' work folders (git worktrees, branch mode)
```

**Settings → Data folder → Change folder…** moves everything safely. It copies the files, checks every one with SHA-256, checks the database's integrity, moves the worktrees with `git worktree move`, then switches. If any step fails, AutoHive stays on the old folder. You can also **use data already in a folder** or **start fresh**.

**Settings → Storage and clean-up** shows what takes space and removes, on request: files of finished tasks (optionally also from History), bee logs, old backups, leftover work folders, snapshots of projects with no open task, and empty space in the database. Open tasks and your project folders are never touched.

Where the data folder is remembered: `%APPDATA%\AutoHive\settings.json`, or in portable mode `autohive-settings.json` next to `AutoHive.exe`.

## For developers

```
npm install
npm run dev        # screens with hot reload + Electron
npm test           # engine tests (Queen loop, data folder move, detection, parsing)
npm run typecheck
npm run dist       # Windows portable .exe and installer in release\
```

| Folder | What's in it |
|---|---|
| `src/main/queen.ts` | The loop and every decision the beekeeper can make |
| `src/main/bees.ts` | Default bees, tool rules, prompts, result parsing |
| `src/main/runner.ts` | Runs one bee through Claude Code and streams its progress |
| `src/main/azure.ts` | Azure Boards, Repos and pull requests (REST 7.1) |
| `src/main/git.ts` | Worktrees, commits, push |
| `src/main/folder.ts` | Data folder checks and the safe move |
| `src/main/db.ts` | SQLite (sql.js, no native build) |
| `src/main/detect.ts` | Works out build and test commands for a repository |
| `src/renderer/` | The screens (React) |

Each bee ends its answer with one line, which the Queen reads:
`AUTOHIVE_RESULT {"status": "done|changes|question|too_large|failed", "summary": "...", "question": "..."}`

## Known limits in Phase 1
- Windows only, and the app isn't code-signed yet. Windows SmartScreen may warn the first time you run it: choose More info → Run anyway, or ask IT to allow it.
- If Claude Code is not signed in, the task stops at once with the steps to sign in (no wasted retries).
- One user. There's no team server, sign-in or roles yet (Phase 3).
- TFVC projects work directly in the folder only. In a server workspace, the automatic check-out needs PowerShell to be allowed on your PC; if a bee says a file is read-only, check it out in Visual Studio (or use Source Control Explorer → Compare → Reconcile afterwards) and ask the bee to try again.
- The check that keeps other projects read only, like the server-workspace check-out, runs through PowerShell. If your PC blocks PowerShell, the bees are still told never to change other projects, but nothing stops an edit there. View changes shows only this project's files, so check the other project's pending changes in Visual Studio after such a task.
- Taking a conversation back (Edit and resend, Redo) uses Claude Code's own conversation files; Test my setup says whether it works on your PC.
- Autocorrect and the red underline use Windows' own spell checker (the languages set in Windows). They were built and unit-tested without it, so try them once on your PC.
- **Open in Visual Studio** opens the file in the Visual Studio that is open; jumping to the line uses Visual Studio's own Edit.GoTo command, which some versions ignore when Visual Studio is busy.
- No CI Fixer bee yet. Pipelines results aren't read (Phase 2).
- The Queen picks up new work items by checking Azure Boards every few minutes. There are no webhooks.

## License

© 2026 Surya Prakash J. All rights reserved. See [LICENSE](LICENSE): you may view the code and run the app for your own use, but not copy, publish, sell or build on it without written permission.
