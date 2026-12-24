# AutoHive: Quick Guide

*How to work with AutoHive, in 5 minutes.*

---

## What is it?

AutoHive is a desktop app with AI helpers called **bees**. You give them a development task, they work on it, and they **ask you** whenever a decision is yours. You always check the result and check it in yourself.

---

## Before you start

- Windows 10 or 11
- **Claude Code** installed and signed in
- **Git for Windows**
- Your project's normal build tools (for example Visual Studio)

---

## Get started

1. Copy the **AutoHive .exe** to a folder and double-click it. No installation, no admin rights.
2. Follow the short setup: choose a folder for AutoHive's data, connect to TFS if you use it, and add your project folder.
3. On the **Hive** page, click **Wake the hive**.

---

## How to work, in 4 steps

### 1. Give a task

There are two ways to give the bees work, both on the **Hive** page.

**+ New cell**: write a task yourself.

| Option | What it does |
|---|---|
| **Start from a template** | Fill the window from a task you saved before. |
| **Project** | Which project the bees work on. **Sync now** gets the latest code first. |
| **Work item number** + **Fetch** | Fills in the title and description from Azure Boards. |
| **Title** and **What should be done** | Or write the task yourself. |
| **Add files** | Screenshots, error messages, logs, PDFs or Word files. You can also paste a screenshot (Ctrl+V). |
| **Who does this task?** | **All the bees** or **Choose bees** (see below). |
| **Kind of task** (with All the bees) | Let the bees decide, or say it is a **Bug** or a **New requirement or change**. |
| **How deep?** (bugs) | Let the bees decide, **Quick fix** (just the cause and the fix), or **Full investigation**. |

![The New cell window](quick-guide-images/new-cell.jpg)

Click **Add to the hive** when you are ready. **Save as template** keeps the task to use again.

**Choose bees: only the bees you need**

**All the bees** is the normal way: understand, plan, code, test and review. With **Choose bees** you pick only the bees you need for this task. A quick pick ticks them for you, or tick them yourself:

| Quick pick | What happens |
|---|---|
| **Plan only** | The Planner makes a plan. Nothing in your code changes: you just get the answer. |
| **Plan then code** | The Planner plans, waits for your OK, then the Coder changes the files. Nothing is tested. |
| **Code then test** | The Coder changes the files and the Tester builds and tests them. |
| **Code, test and review** | Coder, then Tester, then the Reviewer checks the work. |

One line under the bees always says in plain words what will happen.

![Choose bees: Plan then code](quick-guide-images/choose-bees.jpg)

**+ From Boards**: pick from your work items.

1. Choose the project. AutoHive lists your open work items from Azure Boards.
2. Tick the ones you want (search by number or words).
3. Choose **Who does these tasks?** and click **Send to the bees**.

Each project can also pick up work by itself (**Projects** page): only when you send it (the default), everything assigned to you, work items with a tag, or a saved query.

### 2. Let the bees work

Each task is a hexagon on the **Hive** page.

| Colour | Meaning |
|---|---|
| Yellow | The bees are working |
| **Orange** | It needs you |
| **Green** | Done, ready for you to check |

### 3. Answer when asked

When a task needs you, it appears in the **Inbox** and you get a notification. Open it, read what the bee says, and use the buttons at the bottom: approve, answer, or write what you want changed. You can also chat with the bee and ask "why?".

### 4. Check and finish

When the task is green, click **Review changes** to see what changed. Undo anything you don't want. Then **build, test and check in yourself**, and click **Mark done**.

---

## The main parts of AutoHive

### Lead bee and Separate bees

There are two ways for the bees to work on a task. You choose on the **Bees** page.

- **Lead bee** (the normal way): one bee does the task from start to end, step by step (understand, plan, code, test), like one developer who remembers everything. Then a reviewer bee checks the work.
- **Separate bees**: each step is done by its own bee: a Planner, a Coder, a Tester and so on.

Either way, you can pick only the steps you need for a task, for example **Plan only** when you just want a plan.

### Rules

The **Rules** page lists what every bee must follow, for example "we only work in DEV". Some rules come with AutoHive, and you can add your own in plain sentences, for all projects or just one.

### Projects

The **Projects** page has your project folders. Add a project once, and the bees can work on it. Each project has its own settings, like how work reaches the bees.

### History

The **History** page keeps all your past tasks. Search by work item number, title or file, and open any task to see what the bees did.

---

## Manual, Semi-auto or Full auto

How often should the bees stop and ask you? Choose in **Settings → Bees and limits → Auto Mode**.

![Auto Mode in Settings](quick-guide-images/modes.jpg)

| Mode | The bees stop… | Good for |
|---|---|---|
| **Manual** (default) | after **every step**, and wait for your OK | Your first weeks, and important work. You see everything. |
| **Semi-auto** | only at the points you tick, for example **before coding starts** (you approve the plan) | Daily work, once you trust the bees. |
| **Full auto** | only when the work is **finished** (or there is a problem) | Small, clear tasks. |

In every mode the bees still ask you when they have a question, and you always review the result yourself. **Emergency stop** stops everything at once.

---

## Good to know

- **Keep tasks small.** One screen or one bug at a time gives better results and costs less.
- **Busy?** The **⋯** menu on a task lets you do it later, remove it, or delete it.
- **Usage limits** stop a task before it costs too much. You can allow more when you want.
- The bees **never** check in, deploy, send emails or change other projects. You stay in control.

---

## Need help?

Go to **Settings → Health check → Full check**. If something is still wrong, go to **Settings → About → Details**, click **Copy details**, and send it to the AutoHive owner.

---

*AutoHive © 2026 Surya Prakash J. All rights reserved. For internal use only. Do not share outside your team.*
