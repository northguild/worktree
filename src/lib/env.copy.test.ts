import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copyEnvFilesFromRootPath } from "./env.js";

// The selection is git's, so these cases run it for real in a temporary
// repository instead of asserting on a mocked `ls-files`. The suite-wide mock of
// ./cli.js (test-setup.ts) is replaced with the real module for this file only.
vi.mock("./cli.js", async (importOriginal) => await importOriginal());

const gitRoot = vi.hoisted(() => ({ value: "" }));
vi.mock("./git.js", () => ({
  gitGetRootPath: () => Promise.resolve(gitRoot.value),
}));

vi.mock("ora", () => ({
  default: vi.fn().mockReturnValue({
    start: vi.fn().mockReturnValue({ fail: vi.fn(), stop: vi.fn() }),
  }),
}));

let repo: string;
let destination: string;

function git(...args: string[]) {
  execFileSync("git", args, { cwd: repo, stdio: "pipe" });
}

function write(root: string, file: string, content = "secret") {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wt-copy-")));
  destination = fs.mkdtempSync(path.join(os.tmpdir(), "wt-copy-dest-"));
  gitRoot.value = repo;
  // The machine's global and system git config (signing, a global excludes
  // file) must not leak into the selection under test.
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  // With core.excludesFile unset git reads $XDG_CONFIG_HOME/git/ignore, then
  // $HOME/.config/git/ignore; neither stub above disables that fallback.
  git("config", "core.excludesFile", os.devNull);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(destination, { recursive: true, force: true });
});

// The #181 example file lists `config/master.key`; the Phase 6 Done-when says
// it is copied when listed and gitignored, and not otherwise.
describe("copyEnvFilesFromRootPath — copy patterns, against a real repository", () => {
  it("copies a gitignored config/master.key when it is listed, and reports it", async () => {
    write(repo, ".gitignore", "config/master.key\n");
    write(repo, "config/master.key", "abc123");

    const copied = await copyEnvFilesFromRootPath(destination, {
      copy: ["config/master.key"],
    });

    expect(copied).toEqual(["config/master.key"]);
    expect(
      fs.readFileSync(path.join(destination, "config/master.key"), "utf8"),
    ).toBe("abc123");
  });

  it("does not copy that file when no pattern lists it", async () => {
    write(repo, ".gitignore", "config/master.key\n");
    write(repo, "config/master.key");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual([]);
    expect(fs.existsSync(path.join(destination, "config"))).toBe(false);
  });

  it("does not copy a tracked file that matches a pattern", async () => {
    write(repo, "config/master.key");
    git("add", "config/master.key");
    git("commit", "-q", "-m", "track it");

    expect(
      await copyEnvFilesFromRootPath(destination, {
        copy: ["config/master.key"],
      }),
    ).toEqual([]);
    expect(fs.existsSync(path.join(destination, "config/master.key"))).toBe(
      false,
    );
  });

  it("does not copy an untracked file that is not gitignored", async () => {
    write(repo, "config/master.key");

    expect(
      await copyEnvFilesFromRootPath(destination, {
        copy: ["config/master.key"],
      }),
    ).toEqual([]);
  });

  it("matches a glob, nested, alongside the env files", async () => {
    write(repo, ".gitignore", "*.pem\n.env\n");
    write(repo, "certs/dev/a.pem");
    write(repo, "certs/b.pem");
    write(repo, ".env");

    const copied = await copyEnvFilesFromRootPath(destination, {
      copy: ["certs/**/*.pem"],
    });

    expect(copied.sort()).toEqual([".env", "certs/b.pem", "certs/dev/a.pem"]);
  });

  it("keeps the node_modules exclusion for a pattern that would match inside it", async () => {
    write(repo, ".gitignore", "node_modules/\n*.key\n");
    write(repo, "node_modules/dep/x.key");
    write(repo, "config/master.key");

    const copied = await copyEnvFilesFromRootPath(destination, {
      copy: ["**/*.key"],
    });

    expect(copied).toEqual(["config/master.key"]);
  });
});

// #279 Phase 3 (D8): a file is copied when it is gitignored AND matches a
// pattern in the root `.worktreeinclude`, Claude Code's rule (worktrees.md,
// "Copy gitignored files into worktrees"). Expected values are that rule's
// own wording, not read back from the implementation.
describe("copyEnvFilesFromRootPath — .worktreeinclude, against a real repository", () => {
  it("copies and lists a gitignored file that matches a pattern", async () => {
    write(repo, ".gitignore", "config/master.key\n");
    write(repo, ".worktreeinclude", "config/master.key\n");
    write(repo, "config/master.key", "abc123");

    const copied = await copyEnvFilesFromRootPath(destination);

    expect(copied).toEqual(["config/master.key"]);
    expect(
      fs.readFileSync(path.join(destination, "config/master.key"), "utf8"),
    ).toBe("abc123");
  });

  it("does not copy a tracked file that matches a pattern", async () => {
    write(repo, ".worktreeinclude", "config/master.key\n");
    write(repo, "config/master.key");
    git("add", "config/master.key");
    git("commit", "-q", "-m", "track it");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual([]);
    expect(fs.existsSync(path.join(destination, "config/master.key"))).toBe(
      false,
    );
  });

  it("does not copy an untracked file that is not gitignored", async () => {
    write(repo, ".worktreeinclude", "config/master.key\n");
    write(repo, "config/master.key");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual([]);
  });

  it("does not copy a gitignored file no pattern names", async () => {
    write(repo, ".gitignore", "*.key\n");
    write(repo, ".worktreeinclude", "a.key\n");
    write(repo, "a.key");
    write(repo, "b.key");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual(["a.key"]);
  });

  it("lets a ! pattern exclude a file an earlier pattern matched", async () => {
    write(repo, ".gitignore", "*.key\n");
    write(repo, ".worktreeinclude", "*.key\n!b.key\n");
    write(repo, "a.key");
    write(repo, "b.key");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual(["a.key"]);
  });

  it("copies nothing under node_modules, whatever the pattern", async () => {
    write(repo, ".gitignore", "node_modules/\n*.key\n");
    write(repo, ".worktreeinclude", "**/*.key\n");
    write(repo, "node_modules/dep/x.key");
    write(repo, "config/master.key");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual([
      "config/master.key",
    ]);
  });

  it("joins the env files and the copy patterns in one list", async () => {
    write(repo, ".gitignore", ".env\n*.key\n*.pem\n");
    write(repo, ".worktreeinclude", "*.key\n");
    write(repo, ".env");
    write(repo, "a.key");
    write(repo, "c.pem");

    const copied = await copyEnvFilesFromRootPath(destination, {
      copy: ["c.pem"],
    });

    expect(copied.sort()).toEqual([".env", "a.key", "c.pem"]);
  });

  it("copies a matching file that sits inside an ignored directory", async () => {
    write(repo, ".gitignore", ".venv/\n");
    write(repo, ".worktreeinclude", ".venv/pyvenv.cfg\n");
    write(repo, ".venv/pyvenv.cfg");
    write(repo, ".venv/lib/site.py");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual([
      ".venv/pyvenv.cfg",
    ]);
  });

  // #392 review: the selection used to list every ignored file in the
  // repository, and `run` rejects past 1 MiB of output. Here the ignored
  // directory holds about 1.1 MiB of names and the pattern matches one file.
  it("copies the match when the repository's ignored files run past 1 MiB of names", async () => {
    write(repo, ".gitignore", "build/\n*.key\n");
    write(repo, ".worktreeinclude", "*.key\n");
    write(repo, "a.key");
    fs.mkdirSync(path.join(repo, "build"));
    const long = "x".repeat(230);
    for (let index = 0; index < 4800; index++) {
      fs.writeFileSync(path.join(repo, "build", `${long}${index}`), "");
    }

    expect(await copyEnvFilesFromRootPath(destination)).toEqual(["a.key"]);
  });

  it("treats an empty .worktreeinclude as no patterns", async () => {
    write(repo, ".gitignore", "*.key\n");
    write(repo, ".worktreeinclude", "");
    write(repo, "a.key");

    expect(await copyEnvFilesFromRootPath(destination)).toEqual([]);
  });
});

// #202: git lists a gitignored nested repository as one directory entry ending
// in `/`, and the pathspecs do not filter it. Expected values are the real
// files only: `.env` and the `.dev.vars` beside the nested repositories.
describe("copyEnvFilesFromRootPath — a gitignored nested repository, against a real repository", () => {
  it("copies the real env files and skips a nested worktree and a nested git init", async () => {
    write(repo, "README.md");
    git("add", "README.md");
    git("commit", "-q", "-m", "initial");
    git("worktree", "add", "-q", "linked", "-b", "linked-branch");
    git("init", "-q", "plain");
    write(repo, ".gitignore", "linked/\nplain/\n.env\n.dev.vars\n");
    write(repo, ".env", "root");
    write(repo, "app/.dev.vars", "app");

    const copied = await copyEnvFilesFromRootPath(destination);

    expect(copied.sort()).toEqual([".env", "app/.dev.vars"]);
    expect(fs.readFileSync(path.join(destination, ".env"), "utf8")).toBe(
      "root",
    );
    expect(fs.existsSync(path.join(destination, "linked"))).toBe(false);
    expect(fs.existsSync(path.join(destination, "plain"))).toBe(false);
  });
});

// #206: git lists a gitignored symlink to a directory bare, with no trailing
// `/`, so only the filesystem can tell it from a file. Expected values follow
// what copyFileSync can copy: a link to a file arrives as that file's content,
// while a link to a directory or to nothing is skipped without stopping the
// entries after it.
describe("copyEnvFilesFromRootPath — gitignored symlinks, against a real repository", () => {
  it("copies a link to a file and the files after a directory link, and skips a link to nothing", async () => {
    write(repo, ".gitignore", ".env*\n");
    fs.mkdirSync(path.join(repo, "d"));
    write(repo, ".env.real", "A=1");
    fs.symlinkSync("d", path.join(repo, ".env.a-dirlink"));
    fs.symlinkSync("nowhere", path.join(repo, ".env.b-dangling"));
    fs.symlinkSync(".env.real", path.join(repo, ".env.c-filelink"));

    const copied = await copyEnvFilesFromRootPath(destination);

    expect(copied).toEqual([".env.c-filelink", ".env.real"]);
    expect(
      fs.readFileSync(path.join(destination, ".env.c-filelink"), "utf8"),
    ).toBe("A=1");
    expect(fs.existsSync(path.join(destination, ".env.a-dirlink"))).toBe(false);
  });
});
