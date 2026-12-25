# AsyncGuard

**You deployed new code. The jobs in your queue were written by the old code.**

AsyncGuard reads both versions of a [BullMQ](https://bullmq.io) project and tells you, before you
merge, which jobs will break.

**[Try it live](https://asyncguard-drab.vercel.app)**, on the sample shop or your own public repository.
The server is on a free plan, so the first check after a quiet spell can take about a minute.

![A real run: the check fails, an AI writes a fix, the checks pass and the waiting jobs run](docs/demo.gif)

<sub>A real run on the built-in sample shop. The wait for the AI is sped up, and the AI does not find
a fix every time. <a href="docs/demo.mp4">Video in full quality</a></sub>

## The bug that type checks and tests miss

At 17:00 your code puts this job in a queue:

```json
{ "orderId": "ord_1041", "customerId": "cus_1041", "amount": 499 }
```

No worker has picked it up yet. At 17:05 you deploy a small rename:

```diff
- await charge(job.data.customerId, job.data.amount);
+ await charge(job.data.customerId, job.data.amountInPaise);
```

```text
          your code                 Redis
17:00     old version  --adds-->    { amount: 499 }
17:05     new version deployed      { amount: 499 }   still waiting
17:06     new version  <--reads--   { amount: 499 }

          job.data.amountInPaise is undefined
```

TypeScript is happy and the tests pass, because both only ever see the new code. A queue connects two
versions of it.

The same trap works in three directions, and AsyncGuard checks all of them:

| Job written by | Read by | When it happens |
| --- | --- | --- |
| old code | new worker | jobs that are already waiting, delayed or retrying |
| new code | old worker | during a rolling deploy |
| new code | new worker | the producer and the worker in your own change disagree |

It reports missing fields, changed types, removed workers, job names without a `case`, likely renames,
and values that do not survive JSON (`Date`, `Map`, `Set`, `bigint`, functions).

## See it in a minute

```
npm install
npm run demo
```

The demo makes a throwaway repository, renames a job field and checks it. From its output, shortened:

```text
AsyncGuard: Unsafe to deploy
Compared your files with main: 1 queue, 1 place that sends jobs, 1 worker.

BREAKING  orders / process  worker.ts:4
  New worker needs `amountInPaise`, but waiting jobs do not have it
  ...
  Fix: Make `amountInPaise` optional in the new worker and give it a fallback for old jobs.

BREAKING  orders / process  api.ts:6
  Old workers need `amount`, but new jobs do not send it
  ...
  Fix: Deploy every worker before any producer, or keep sending the field for one release.

Release plan
  1. Release 1: change only the worker so that it accepts both the old and the new data.
  2. Deploy every worker. Leave the producers as they are.
  3. Release 2: deploy the producers that send the new data.
  4. Wait until no old job is left. Check waiting, delayed, repeating and failed jobs.
  5. Release 3: remove support for the old data.
```

## The AI proposes, the checker decides

`fix` asks a model (NVIDIA's Nemotron 3.5 Super or Claude Opus 5.5) to write the first release of your
change: code that is safe to deploy now. The model never says when it is done. The checker does.

```text
  findings + the files around your queues
                  |
                  v
               model  ----->  try_fix(edits)  ----->  checks  -- all pass -->  you read the diff
                  ^                                     |
                  +---------- why it failed ------------+
```

A fix is accepted only when:

- no breaking change is left,
- it compiles, with no new `any`, type assertion, `!` or `@ts-` comment,
- the workers still understand what your change added, so the change was not just undone,
- jobs that were sent before are still sent.

The model gets four tries (six for Nemotron, which misses more often). Your files are only touched if
you agree.

```
npm run build:cli
node dist-cli/cli.js fix --dir path/to/your/project
```

Put one key in a `.env` file in the folder you run it from:

```
NVIDIA_API_KEY=your-key       # https://build.nvidia.com
ANTHROPIC_API_KEY=your-key    # https://platform.claude.com
```

The model whose key is set is used, and Claude when both are. `--ai nemotron` or `--ai claude`
chooses. For Claude you can also sign in with `ant auth login`, using Anthropic's
[command line tool](https://github.com/anthropics/anthropic-cli/releases). `npm run demo:fix` tries it
on the demo, and `--write` changes the files without asking.

> **Before you run it.** The source files around your queues are sent to Anthropic or NVIDIA, and are
> listed first. The model can ask for other TypeScript and config files; files that Git ignores, such
> as `.env`, are never sent. Each run counts against your account. NVIDIA's free access is a trial
> with its own terms, so do not send it private code. No check can judge a value: `amount * 100` and
> `amount` have the same type, so read the diff.

Real fixes have been run with Nemotron. The Claude path is tested with a stand-in model only.

## Use it

### On every pull request

It marks the lines that break, keeps one comment up to date and fails the check when the change is
unsafe.

1. In the project you want to check, copy [examples/asyncguard.yml](examples/asyncguard.yml) to
   `.github/workflows/asyncguard.yml`.
2. To block merging, require the `asyncguard` check in that repository's branch rules.

| Input | Default | Meaning |
| --- | --- | --- |
| `dir` | `.` | Folder to check |
| `base` | base commit of the pull request | Git ref that is deployed now |
| `strict` | `false` | Also fail when something needs review |
| `comment` | `true` | Write the result on the pull request |

The output `verdict` is `safe`, `review`, `unsafe` or `empty`. Install the project's packages before
the action, as the example does (with pnpm or Yarn, change that step). Pull requests from forks get a
read-only token, so there is no comment, but the line marks and the check result still appear.

### In the terminal

Point it at a Git repository that has its packages installed:

```
npm run build:cli
node dist-cli/cli.js check --dir path/to/your/project
```

| Option | Meaning |
| --- | --- |
| `--base <ref>` | Git ref that is deployed now. Default: `main` or `master` |
| `--dir <path>` | Folder to check. Default: current folder |
| `--format <type>` | `text`, `markdown` or `json` |
| `--strict` | Also fail when something needs review |

It compares your working files, uncommitted ones included, with the base ref. `check` sends nothing
anywhere. Exit code `0` means no breaking change was found, `1` means unsafe and `2` means the check
could not run.

### In the browser

Needs Node 22.13 or newer, for its built-in SQLite.

```
npm install
npm run build
npm start
```

Open http://localhost:8787.

- **Sample shop:** six files with queues, checked in your browser. Pick a change, or edit the files.
- **Your repository:** press **New check** and paste a public GitHub repository or pull request.

| View | Shows |
| --- | --- |
| Canvas (`1`) | Each file as a sheet on a desk, joined by the queues its jobs go through |
| Ribbon (`2`) | The files side by side with added and removed lines |
| Focus (`3`) | One file at a time, with the list of problems |

The **Report** panel (`Ctrl B`) says whether the change is safe, shows a job that would fail, lists the
fix in order and replays sample jobs through the old or new worker. The sample jobs are made up from
your types; they are not read from a real queue. **Fix with AI** appears when the server has a key. In
the sample you can put the fix in the editor and undo it; for a repository you can copy the new files,
and nothing is written to GitHub. `Ctrl K` searches files and commands.

While working on the code, run `npm run server` and `npm run dev` separately, and the page updates as
you save.

To host it yourself, `render.yaml` runs the server on Render, and `vercel.json` puts the page on Vercel
and passes `/api` on to that server (change the address in it to yours). **Fix with AI** stays off there
until you add a key in Render, and then anyone who can open the site spends that key's credits.

## How it works

```text
  deployed ref  --+
                  +-->  TypeScript checker  -->  job shapes per queue  -->  rules  -->  findings
  your files    --+     Queue<T>, Worker<T>                                             + release plan
```

- **Code is read, never run.** That is why it can look at a repository you do not trust.
- **Unknown is never safe.** What it cannot read is marked for review.
- **The checker judges the model.** A fix that only silences the types is rejected.
- **A small server.** No web framework: checks wait in a queue and are kept in SQLite. Each check
  and AI fix gets its own thread, with a memory limit sized to the host, and they take turns, so it
  fits in 512 MB. A repository that needs more is turned down with a message.

For repositories from the web page: only `github.com` over HTTPS; Git runs without a shell, a stored
password or hooks, into a bare repository, so nothing is checked out; the download is deleted
afterwards; and new checks and AI fixes are rate limited.

## What it cannot see

- A change in meaning with the same type, such as rupees to paise.
- Code that does not type check. `check` compares the declared job types, so run your type check too.
- Queue and job names built at run time. They are marked for review.
- NestJS decorators (`@InjectQueue`, `@Processor`), for now.
- Workers or producers in another repository. They are assumed to match the old code.
- Tuples, recursive types, index signatures and `Record`. They are marked for review.
- Queues other than BullMQ.

<details>
<summary>Server API, settings and safety limits</summary>

| Request | Does |
| --- | --- |
| `POST /api/checks` | Queues a check: `{ "source", "base"?, "head"?, "folder"? }`. Answers `202` |
| `GET /api/checks/:id` | The status and, when done, the result |
| `GET /api/checks` | The history of this browser |
| `DELETE /api/checks/:id` | Removes one |
| `POST /api/fixes` | Asks the model for a fix: `{ "before", "after" }`, each a map of file to text |
| `GET /api/fixes/:id` | The progress of a fix and, when done, the result |

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Port to listen on |
| `HOST` | `127.0.0.1` | Set to `0.0.0.0` to accept other computers |
| `ASYNCGUARD_DATA` | `data/` | Folder for the database |
| `ASYNCGUARD_AI` | by key | `claude`, `nemotron` or `off` |

The server reads `NVIDIA_API_KEY` or `ANTHROPIC_API_KEY` from its environment or from `.env` in this
folder. The key never reaches the page. A server that other computers can reach spends your credits for
whoever uses it, so there the AI fix stays off unless `ASYNCGUARD_AI` names a model.

At most 10 new checks a minute from one address, and 10 waiting. At most 3 AI fixes a minute and 3
waiting; one fix is at most 300,000 characters of TypeScript and 15 minutes.

The database keeps each result with the source of the files around the queues. The history belongs to a
random id kept in the browser. It is not a sign-in: anyone who has the address of a check can open it.
Add real sign-in before putting this on the internet for other people's private work.

</details>

<details>
<summary>Where things are in the code</summary>

| File | Purpose |
| --- | --- |
| `src/scan/find.ts` | Finds queues, producers and workers |
| `src/scan/shape.ts` | Turns TypeScript types into comparable shapes |
| `src/scan/scan.ts` | Compares each queue between the two versions |
| `src/scan/snapshot.ts` | Reads files from Git and from disk |
| `src/core/compare.ts` | Compatibility rules and release plan |
| `src/core/replay.ts` | Makes sample jobs and reads them as a worker would |
| `src/agent/agent.ts` | What the model is told, its tools and the retry loop |
| `src/agent/nemotron.ts`, `claude.ts` | How each model is reached |
| `src/agent/verify.ts` | Decides whether a proposed fix is really safe |
| `src/agent/command.ts` | `asyncguard fix`: shows the diff and writes the files |
| `action.yml`, `src/github/` | The GitHub Action and its pull request comment |
| `src/server/` | The web server: downloads two commits, checks them, keeps history |
| `src/App.tsx`, `src/ui/` | The web page |
| `test/` | Engine, repository, action, server and agent tests |

</details>

## Tests

```
npm test
```

No test needs a key or costs money.
