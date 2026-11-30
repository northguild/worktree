import fs from "node:fs";
import path from "node:path";
import { run, runCapturing } from "./cli.js";
import chalk from "./color.js";
import { gitGetRootPath } from "./git.js";
import { createSpinner } from "./progress.js";

/**
 * Env-shaped filenames, widened past the two this tool used to name. `.env` and
 * `.env.local` miss every framework variant — `.env.development`,
 * `.env.production`, `.env.test`, `.env.staging` and the `.env.*.local`
 * override layer Next.js documents — plus wrangler's `.dev.vars` and direnv's
 * `.envrc`.
 *
 * These are git pathspecs rather than a glob library's patterns because the
 * selection below is made by git. A leading `**` matches zero or more
 * directories, so each one matches at the repository root as well as nested.
 */
const ENV_FILE_PATHSPECS = [
  ":(glob)**/.env*",
  ":(glob)**/.dev.vars*",
  ":(glob)**/.envrc",
];

/**
 * `node_modules` is itself gitignored, so every env file a dependency ships
 * would otherwise qualify below. It is excluded explicitly rather than left to
 * that coincidence: those files are not the user's, and a worktree that has
 * never been installed has no directory to copy them into.
 */
const NODE_MODULES_PATHSPEC = ":(glob,exclude)**/node_modules/**";

/**
 * The root file whose gitignore-syntax patterns choose more files to copy. It
 * is Claude Code's name and rule: a file is copied when it is gitignored *and*
 * matches a pattern here.
 */
const WORKTREEINCLUDE_FILE = ".worktreeinclude";

/**
 * Whether copyFileSync can copy this path as a file. A link to nothing (ENOENT)
 * or a link loop (ELOOP) is not one. Any other stat error keeps the path, so
 * the copy below fails on it loudly and names the file, rather than the file
 * vanishing from the list in silence.
 */
function isRegularFile(filePath: string) {
  try {
    return fs.statSync(filePath).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP") {
      return false;
    }
    return true;
  }
}

/**
 * What git is not carrying into the new worktree, of the shapes above.
 *
 * `--others --ignored --exclude-standard` is the selection: untracked *and*
 * ignored. A committed `.env.local.example` is carried by the checkout already,
 * so it is not listed and not copied twice; a filename nobody thought to name
 * is listed as long as it is env-shaped and gitignored.
 *
 * `-z` because a path may contain a newline, which git would otherwise quote,
 * and `trim: false` because the answer is a NUL-delimited stream rather than a
 * single value: git sorts bytewise, so a path whose first component starts with
 * a space comes back first, and a trim would rename it to one that is not there.
 *
 * `copyPatterns` are the project file's `copy` globs (D14). They join the env
 * shapes in this one call, so they get the same selection: a tracked file is
 * never listed, and neither is an untracked file that is not gitignored, so a
 * `copy` path has to be gitignored to be copied. The schema has already refused
 * a leading `/` or `:` and any `..`, so a pattern cannot leave the repository
 * or carry pathspec magic of its own.
 */
async function gitListIgnoredEnvFiles(
  gitRootPath: string,
  copyPatterns: readonly string[],
) {
  const [selected, included] = await Promise.all([
    gitListIgnored(gitRootPath, copyPatterns),
    gitListWorktreeInclude(gitRootPath),
  ]);
  const seen = new Set(selected);
  return [...selected, ...included.filter((entry) => !seen.has(entry))];
}

/**
 * The files `.worktreeinclude` selects: gitignored, and matching its patterns.
 *
 * git parses the patterns, so gitignore syntax (`!`, `**`, a trailing `/`) is
 * git's rather than ours. `--exclude-from` alone lists the untracked files the
 * patterns match, which is not yet "and ignored"; `check-ignore` then keeps
 * the ones git ignores on its own, which is what keeps a tracked file, or an
 * untracked one nobody ignored, out. Without the file there is nothing to ask
 * git.
 *
 * The candidates go to `check-ignore` rather than being intersected with a
 * listing of everything ignored: that listing walks every file under `dist/`,
 * `target/` or `.venv/`, and past 1 MiB of names `run` rejects it (#392
 * review). `check-ignore` answers for a file inside an ignored directory too.
 */
async function gitListWorktreeInclude(gitRootPath: string) {
  if (!fs.existsSync(path.join(gitRootPath, WORKTREEINCLUDE_FILE))) {
    return [];
  }
  const matching = await gitListFiles(gitRootPath, [
    `--exclude-from=${WORKTREEINCLUDE_FILE}`,
  ]);
  if (matching.length === 0) {
    return [];
  }
  // `-z` both ways, as in the listing above. Exit 1 is "none of them ignored".
  const result = await runCapturing("git", ["check-ignore", "-z", "--stdin"], {
    cwd: gitRootPath,
    trim: false,
    input: `${matching.join("\0")}\0`,
  });
  if (result.exitCode === 1) {
    return [];
  }
  if (result.exitCode !== 0) {
    throw new Error(
      `git check-ignore exited with code ${result.exitCode}: ${result.stderr}`,
    );
  }
  const ignored = new Set(result.stdout.split("\0"));
  return matching.filter((entry) => ignored.has(entry));
}

/**
 * `ls-files --others --ignored` under `excludeArgs`, with `node_modules` out
 * and the nested-repository and broken-link entries dropped, as below.
 */
function gitListFiles(gitRootPath: string, excludeArgs: readonly string[]) {
  return gitListIgnored(gitRootPath, [], excludeArgs, []);
}

async function gitListIgnored(
  gitRootPath: string,
  copyPatterns: readonly string[],
  excludeArgs: readonly string[] = ["--exclude-standard"],
  envPathspecs: readonly string[] = ENV_FILE_PATHSPECS,
) {
  const result = await run(
    "git",
    [
      "ls-files",
      "--others",
      "--ignored",
      ...excludeArgs,
      "-z",
      "--",
      ...envPathspecs,
      ...copyPatterns.map((pattern) => `:(glob)${pattern}`),
      NODE_MODULES_PATHSPEC,
    ],
    { cwd: gitRootPath, trim: false },
  );

  // A gitignored nested repository (a `git init` or a linked worktree inside
  // this one) is listed as a single directory entry ending in `/`, and the
  // pathspecs above do not filter it. A file path never ends in `/`, so such an
  // entry is a directory and copyFileSync would throw on it.
  //
  // A gitignored symlink to a directory is listed bare, with no trailing `/`,
  // so the suffix cannot tell it from a file; only the filesystem can. stat
  // follows the link, which is what copyFileSync does too: a link to a file is
  // copied as that file's content, while a link to a directory (ENOTSUP on
  // macOS) or to nothing (ENOENT) would abort the loop and strand every entry
  // after it.
  return result
    .split("\0")
    .filter(
      (entry) =>
        entry &&
        !entry.endsWith("/") &&
        isRegularFile(path.join(gitRootPath, entry)),
    );
}

/**
 * A path is printed bare when it reads back as itself, and JSON-quoted when it
 * does not. This listing exists so a human can spot a file that should not be
 * there, and a path that misrepresents itself defeats exactly that: a leading
 * space shows only as a misaligned column, and a path containing a newline —
 * which is why the listing above is read with `-z` — would print across two
 * lines and read as two separate files.
 */
function renderPath(envFile: string) {
  const quoted = JSON.stringify(envFile);
  // Two separate tells. JSON escaping catches a newline, a tab or a quote; it
  // does not touch a plain leading or trailing space, which is the likelier
  // case and the one that shows as nothing at all.
  const misleads =
    quoted.slice(1, -1) !== envFile || envFile.trim() !== envFile;
  return misleads ? quoted : envFile;
}

/**
 * Every copied path is printed, one per line, because this list is the only
 * moment a human is shown what their repository is actually handing over.
 * Selection is by name shape and ignore rules, not by a list anyone curated, so
 * it legitimately picks up whatever is lying around — a `.env.backup` someone
 * dumped years ago, a colleague's `.env.production` — and those are exactly the
 * files worth noticing before an agent or an editor opens the new worktree.
 *
 * The paths are relative to the repository root rather than absolute: the
 * interesting part of `docs/worker/.dev.vars` is `docs/worker`, and an absolute
 * prefix repeated down the column is what buries it.
 *
 * `copy` is the project file's patterns (D14); the files they select are copied
 * and listed with the env files, in the one list.
 *
 * Resolves with the paths copied, relative to the repository root as printed.
 *
 * The whole report goes to stdout, heading included (stderr when `report` says
 * so). The spinner covers only
 * the lookup, and is stopped rather than resolved into the heading, because ora
 * writes to stderr: a heading there and its rows here would split the report in
 * two under any redirection, which is the one situation where someone is
 * reading this list rather than glancing at it.
 */
export async function copyEnvFilesFromRootPath(
  destinationWorktreePath: string,
  {
    report = "stdout",
    copy = [],
  }: { report?: "stdout" | "stderr"; copy?: readonly string[] } = {},
): Promise<string[]> {
  // A run whose stdout carries a machine-readable document sends the report to
  // stderr instead, so the document stays the only thing on stdout.
  const say = report === "stderr" ? console.error : console.log;
  const gitRootPath = await gitGetRootPath();
  const spinner = createSpinner("Looking for env files to copy").start();

  let envFiles: string[];
  try {
    envFiles = await gitListIgnoredEnvFiles(gitRootPath, copy);
  } catch (error) {
    // Without this the spinner keeps ticking while the error surfaces past it,
    // and ora's stream hook is never uninstalled.
    spinner.fail("Could not look for env files to copy");
    throw error;
  }
  spinner.stop();

  // Said out loud rather than passed over in silence. A worktree missing the
  // env file someone expected looks identical to one that never needed any, and
  // this line is what separates "none found" from "the copy never ran".
  // With patterns the list is no longer only env files, so it says "files".
  const noun =
    copy.length > 0 ||
    fs.existsSync(path.join(gitRootPath, WORKTREEINCLUDE_FILE))
      ? "file"
      : "env file";
  if (envFiles.length === 0) {
    say(`No ${noun}s to copy from ${gitRootPath}`);
    return [];
  }

  say(
    `Copying ${chalk.bold(envFiles.length)} ${noun}${envFiles.length === 1 ? "" : "s"} from ${gitRootPath}:`,
  );

  for (const envFile of envFiles) {
    const sourceFile = path.join(gitRootPath, envFile);
    const destinationFile = path.join(destinationWorktreePath, envFile);
    try {
      // A directory holding nothing but ignored files is absent from a fresh
      // worktree, so the parent is created before the copy rather than letting
      // copyFileSync throw ENOENT into a tree that already exists.
      fs.mkdirSync(path.dirname(destinationFile), { recursive: true });
      fs.copyFileSync(sourceFile, destinationFile);
    } catch (error) {
      // The worktree is already on disk by the time this runs, so the failure
      // has to say that: the tree is not rolled back, and the remedy is one
      // copy by hand rather than re-running the command.
      throw new Error(
        `Could not copy ${renderPath(envFile)} into the new worktree at ${destinationWorktreePath}. The worktree was created — copy the file across by hand.`,
        { cause: error },
      );
    }
    say(`  ${chalk.green("✔")} ${renderPath(envFile)}`);
  }

  return envFiles;
}
