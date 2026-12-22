# AsyncGuard

Checks whether a change can break BullMQ jobs that are already in a queue.

## Try it

```
npm install
npm run demo
```

The demo creates a small throwaway repository, renames a job field and checks it.

## Check your own project

Build the command once:

```
npm run build:cli
```

Then point it at a Git repository that has its packages installed:

```
node dist-cli/cli.js check --dir path/to/your/project
```

| Option | Meaning |
| --- | --- |
| `--base <ref>` | Git ref that is deployed now. Default: `main` or `master` |
| `--dir <path>` | Folder to check. Default: current folder |
| `--format <type>` | `text`, `markdown` or `json` |
| `--strict` | Also fail when something needs review |

Exit code `0` means no breaking change was found, `1` means unsafe and `2` means the check could
not run. It compares your working files, including uncommitted ones, with the base ref. It reads
code and never runs it.

## GitHub Action

Checks every pull request, marks the lines that break, keeps one comment up to date and fails the
check when the change is unsafe.

1. In the project you want to check, copy [examples/asyncguard.yml](examples/asyncguard.yml) to
   `.github/workflows/asyncguard.yml`.
2. To block merging, require the `asyncguard` check in that repository's branch rules.

| Input | Default | Meaning |
| --- | --- | --- |
| `dir` | `.` | Folder to check |
| `base` | base commit of the pull request | Git ref that is deployed now |
| `strict` | `false` | Also fail when something needs review |
| `comment` | `true` | Write the result on the pull request |

The output `verdict` is `safe`, `review`, `unsafe` or `empty`.

- Install the project's packages before the action, as the example does. With pnpm or Yarn, change
  that step.
- Pull requests from forks get a read-only token, so there is no comment. The line marks and the
  check result still appear.

## The screen

```
npm run dev
```

Open http://127.0.0.1:5173. The command center scans a small sample shop in your browser and shows:

- **Map:** producers, queues and workers, with the broken connection and the fields that changed.
- **Code:** the sample files, deployed and changed side by side. Edit either and the map updates.
- **Jobs:** sample jobs going through the old or new worker, and the data each one carries. The data
  is made up from your types; it is not from a real queue.
- **Plan:** the order to deploy in, and every finding.
- **GitHub:** the workflow to copy.

`Ctrl K` (`Cmd K` on a Mac) opens the command palette. Animations stop when your system asks for
reduced motion.

The screen shows the sample project only. To check your own repository, use the command line or the
GitHub Action.

## What it checks

- **Waiting jobs, new worker:** jobs queued by the old code are processed by the new code.
- **New jobs, old worker:** old workers that are still running pick up new jobs.
- **New jobs, new worker:** the producers and workers in your change agree with each other.

It reports missing fields, changed types, removed workers, job names without a `case`, likely
renames, and values that do not survive JSON (`Date`, `Map`, `Set`, `bigint`, functions). Code it
cannot read is marked for review and never reported as safe.

## Limits

- BullMQ only.
- Queue names and job names must be written in the code. Names built at run time need review.
- NestJS decorators (`@InjectQueue`, `@Processor`) are not supported yet.
- Workers or producers in another repository are assumed to match the old code.
- It cannot see a change in meaning with the same type, such as rupees to paise.
- Tuples, recursive types, index signatures and `Record` are marked for review.

## Code

| File | Purpose |
| --- | --- |
| `src/scan/find.ts` | Finds queues, producers and workers |
| `src/scan/shape.ts` | Turns TypeScript types into comparable shapes |
| `src/scan/scan.ts` | Compares each queue between the two versions |
| `src/scan/snapshot.ts` | Reads files from Git and from disk |
| `src/core/compare.ts` | Compatibility rules and release plan |
| `src/core/replay.ts` | Makes sample jobs and reads them as a worker would |
| `action.yml`, `src/github/` | The GitHub Action and its pull request comment |
| `src/App.tsx`, `src/ui/` | The screen |
| `src/ui/project/` | The sample project and the in-browser scan |
| `test/` | Engine, repository and action tests |

```
npm test          # all tests
npm run build     # the screen, in dist/
```
