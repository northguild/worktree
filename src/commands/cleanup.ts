import { Flags } from "@oclif/core";
import { BaseCommand } from "../lib/base-command.js";
import chalk from "../lib/color.js";
import {
  gitGetComparisonBase,
  gitGetWorktreeList,
  gitRemoveWorktreesWithProgress,
  hasLiveAgent,
  isSafeToRemove,
} from "../lib/git.js";
import { createSpinner } from "../lib/progress.js";
import { askConfirm } from "../lib/prompt.js";
import type { WorktreeListEntry } from "../lib/types.js";
import {
  formatCount,
  missingPathDetail,
  worktreeListEntryToListName,
} from "../lib/utils.js";

// A worktree cleanup would have swept but for the work sitting in it. Asking the
// predicate about a zeroed copy keeps the safety rule in one place rather than
// restating it here. See CLEANUP-DATA-LOSS-PLAN §3 D1 and D7.
//
// The `safeToRemove` guard in front is what keeps an entry out of both halves of
// the split: without it a worktree whose directory is already gone answers `true`
// to the zeroed probe — the first branch of the predicate never reaches the
// count — and would be reported as skipped and then removed anyway. See
// findings.md F-003.
function isSkippedForUncommittedChanges(wt: WorktreeListEntry): boolean {
  return (
    wt.safeToRemove !== true &&
    !!wt.uncommittedChanges &&
    isSafeToRemove({ ...wt, uncommittedChanges: 0 })
  );
}

// The same shape for a live session. The probe drops the uncommitted count as
// well as the agent, because a worktree an agent is working in usually holds
// both and each entry belongs under exactly one heading: this one claims it, and
// the uncommitted probe above declines it — that probe keeps the agent, so a
// live session makes it answer `false`. The agent wins because it is the reason
// a human cannot simply commit and re-run.
function isSkippedForLiveAgent(wt: WorktreeListEntry): boolean {
  return (
    wt.safeToRemove !== true &&
    hasLiveAgent(wt) &&
    isSafeToRemove({ ...wt, agent: undefined, uncommittedChanges: 0 })
  );
}

// F-059: whatever the two predicates above did not claim, where the reason
// they did not is that cleanup could not tell.
//
// Not every worktree belongs in a report. One tracking a live remote, or
// carrying commits it is meant to be carrying, is simply active work, and
// cleanup has never mentioned those. What must never happen is a worktree held
// back *because the count could not be taken* going unmentioned: that run is
// indistinguishable from one with nothing to do, which is the silence D5 exists
// to break. Before this, such a worktree reached none of the three sets — and a
// dirty one regressed out of the uncommitted-changes heading when Phase 3 began
// requiring a known count, so a worktree with work in it stopped being named.
function isHeldBackAsUncountable(wt: WorktreeListEntry): boolean {
  return wt.safeToRemove !== true && !!wt.aheadUnknownReason;
}

// The tracker's opinion that informs without deciding: the issue is canceled,
// but `isSafeToRemove` did not clear the worktree, and none of the sets above
// claimed it. What is left is a canceled branch whose commits are not confirmed
// on their remote: unpushed commits, a tip the remote did not confirm (a stale
// tracking ref, an unreachable remote), or no live remote at all. A canceled
// worktree held back for uncommitted changes or a live agent whose commits ARE
// confirmed is claimed by those headings first. Excluding the other sets is
// done by the caller, as for the uncountable set. See #114 D4 and section 4.4.
function isCanceledButUnconfirmed(wt: WorktreeListEntry): boolean {
  return (
    wt.safeToRemove !== true &&
    !!wt.pathExists &&
    wt.issue?.state === "canceled"
  );
}

// #382: whatever the sets above did not claim, where the reason is that the
// branch carries commits the base does not have and nothing else keeps it. Its
// remote is gone or was never set, so `isSafeToRemove` reached the count and the
// count was a real, non-zero one with no merge found. Before this such a
// worktree reached none of the other headings and was passed over without a word
// — a run indistinguishable from one with nothing to clean up, which is the
// silence F-059 exists to break. A worktree whose remote is still live is simply
// active work and stays unmentioned, as it always was. `pathExists` is not
// asked: a directory that is gone is already safe, and a record whose `.git` is
// missing (#368) is counted from the repository and belongs here like any other.
// The caller excludes the other sets, so a worktree is under one heading.
function isHeldBackAsUnmerged(wt: WorktreeListEntry): boolean {
  return (
    wt.safeToRemove !== true && !wt.remoteExists && !!wt.ahead && !wt.mergedInto
  );
}

// D6: why this worktree qualified, in the order isSafeToRemove decides it.
//
// Every branch returns a non-empty string, which is the whole point. After
// Phase 3 the safe set is "no remote, or a remote that is gone, plus a counted
// zero ahead" — and `worktreeListEntryToListName` has no detail to show for the
// no-remote case, so it would print a bare `- feature/x`. That bare line is
// what the incident produced, and reading it as "no reason found" is what made
// it possible to approve. A reason is derived here rather than in that renderer
// because it describes a cleanup verdict, and `list` and `remove` render the
// same worktree without asserting one. See §4.4.
function removalReason(wt: WorktreeListEntry): string {
  if (!wt.pathExists) {
    // Returned before any count is consulted, so this says nothing about
    // commits — deliberately. See §9 Q5.
    return missingPathDetail(wt);
  }
  if (wt.remoteExists && wt.issue?.state === "canceled") {
    // A worktree on a live remote qualifies only through D4's last clause, and
    // `remoteReason` below would mislabel it "Remote removed". The key was
    // validated at the boundary and the state is one of the documented types,
    // so nothing from Linear's own text is printed here (D9).
    return `Linear issue ${wt.issue.key} canceled, no unpushed commits`;
  }
  const remoteReason = wt.remote ? "Remote removed" : "No tracked remote";
  // Two ways to carry nothing, and they are not the same finding. "No unpushed
  // commits" says the count was taken and came back zero; "merged into X" says
  // the count is non-zero and every commit in it is already applied in X. A
  // reader who sees the second one next to a branch they remember writing code
  // on can go and check that base, which a reason claiming the branch is empty
  // would have sent them looking for a bug instead.
  return `${remoteReason}, ${
    wt.mergedInto ? `merged into ${wt.mergedInto}` : "no unpushed commits"
  }`;
}

export default class Cleanup extends BaseCommand {
  static override description =
    "Cleanup worktree branches by removing stale ones";
  static override examples = ["<%= config.bin %> <%= command.id %>"];
  static override flags = {
    force: Flags.boolean({
      char: "f",
      description: "Force cleanup without confirmation",
    }),
    // No short alias, deliberately: this one overrules a safety verdict rather
    // than a prompt, and having to spell it out is the point. `--force` is not
    // it — that means "do not ask me", which is a different question.
    "ignore-agents": Flags.boolean({
      description:
        "Remove worktrees even when an agent session is living in them",
    }),
  };

  private logSkipped(skipped: WorktreeListEntry[]) {
    const count = skipped.length;
    this.log(
      `Skipped ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch that has" : "branches that have"} uncommitted changes:`,
    );
    skipped.forEach((wt) => {
      this.log(`- ${worktreeListEntryToListName(wt, "yellow")}`);
    });
  }

  // Rendered with the agent detail on, unlike the report above: the session's
  // name is the whole point here, because it is what tells a human which agent
  // to go and look at before insisting.
  private logSkippedForAgents(skipped: WorktreeListEntry[]) {
    const count = skipped.length;
    this.log(
      `Skipped ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch" : "branches"} with a live agent session:`,
    );
    skipped.forEach((wt) => {
      this.log(
        `- ${worktreeListEntryToListName(wt, "yellow", { agents: true })}`,
      );
    });
  }

  // Held back because the ahead count could not be taken, so cleanup cannot say
  // whether there is anything to lose. Rendered with the ordinary detail list,
  // which carries both the reason the count failed and any uncommitted change
  // count — a worktree can be uncountable and dirty at once, and the run that
  // mentions neither is the one F-059 records.
  private logUncountable(uncountable: WorktreeListEntry[]) {
    const count = uncountable.length;
    this.log(
      `Skipped ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch whose unpushed commits could not be counted" : "branches whose unpushed commits could not be counted"}:`,
    );
    uncountable.forEach((wt) => {
      // Agents on, like the session report below and unlike the uncommitted
      // one. An uncountable worktree an agent is living in lands here rather
      // than under that heading — the agent probe zeroes the change count but
      // keeps the uncounted `ahead`, so it declines the entry — and the whole
      // reason that heading names the session is that it tells a human which
      // agent to go and look at. Losing the name on the way through this
      // heading would drop the more actionable of the two facts.
      this.log(
        `- ${worktreeListEntryToListName(wt, "yellow", { agents: true })}`,
      );
    });
  }

  // The removed worktrees the override swept past a live session. Rendered with
  // the agent detail, from the original entries, because the classified copies
  // carry no agent. Printed in both paths: the confirming path's list shows only
  // `removalReason`, which never names a session. See AGENT-SESSION-JOIN D6.
  private logRemovingDespiteAgents(carried: WorktreeListEntry[]) {
    const count = carried.length;
    this.log(
      `Removing ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch" : "branches"} despite a live agent session:`,
    );
    carried.forEach((wt) => {
      this.log(
        `- ${worktreeListEntryToListName(wt, "yellow", { agents: true })}`,
      );
    });
  }

  // Held back because it carries commits the base does not have. The base is
  // named, because that is the fact a reader can go and check — it is the one
  // `ahead` was counted against for a branch with no live remote. Agents on, like
  // the headings above, for the same reason.
  private logUnmerged(unmerged: WorktreeListEntry[], base: string) {
    const count = unmerged.length;
    this.log(
      `Skipped ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch" : "branches"} with unpushed commits not found in ${base}:`,
    );
    unmerged.forEach((wt) => {
      this.log(
        `- ${worktreeListEntryToListName(wt, "yellow", { agents: true })}`,
      );
    });
  }

  // Rendered with the ordinary detail list, the issue detail and the agent
  // detail: the details carry the count of unpushed commits or of uncommitted
  // changes, which is what tells a reader why the canceled issue did not decide,
  // and the issue detail names the key that did. Agents are on, like the
  // uncountable heading above, because a canceled worktree an agent is living in
  // lands here when its tip is unconfirmed, and losing the session's name would
  // drop the more actionable of the two facts.
  private logCanceledUnconfirmed(held: WorktreeListEntry[]) {
    const count = held.length;
    this.log(
      `Skipped ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch whose Linear issue is canceled but whose commits are not confirmed on its remote" : "branches whose Linear issue is canceled but whose commits are not confirmed on their remote"}:`,
    );
    held.forEach((wt) => {
      this.log(
        `- ${worktreeListEntryToListName(wt, "yellow", { issues: true, agents: true })}`,
      );
    });
  }

  // Each section is guarded here rather than at the call sites, which carry one
  // kind of hold-back far more often than all five at once. An unguarded
  // heading would read "Skipped 0 worktree branches …".
  private logHeldBack(
    skipped: WorktreeListEntry[],
    agentSkipped: WorktreeListEntry[],
    uncountable: WorktreeListEntry[],
    canceledUnconfirmed: WorktreeListEntry[],
    unmerged: WorktreeListEntry[],
    unmergedBase: string,
  ) {
    if (skipped.length > 0) {
      this.logSkipped(skipped);
    }
    if (uncountable.length > 0) {
      this.logUncountable(uncountable);
    }
    if (agentSkipped.length > 0) {
      this.logSkippedForAgents(agentSkipped);
    }
    if (canceledUnconfirmed.length > 0) {
      this.logCanceledUnconfirmed(canceledUnconfirmed);
    }
    if (unmerged.length > 0) {
      this.logUnmerged(unmerged, unmergedBase);
    }
  }

  public async run(): Promise<void> {
    const { flags } = await this.parse(Cleanup);
    const spinner = createSpinner("Gathering worktree branches").start();
    // The override overrules the verdict, not the lookup (D6): sessions are
    // always gathered so that what it sweeps past can be named. The sweep itself
    // is classified on copies with the agent stripped and the verdict re-derived,
    // so the removed set and the hold-back headings are what they would be
    // without agents. `gathered` keeps the originals for the naming.
    const gathered = await gitGetWorktreeList({
      includeAgents: true,
      // The Linear signal is read on every run and is silent without a key
      // (#114 D8); a failed lookup warns once and leaves the verdict as it was.
      includeIssues: true,
      onIssueWarning: (message) => this.warn(message),
    });
    const allWorktrees = flags["ignore-agents"]
      ? gathered.map((wt) => {
          const bare = { ...wt, agent: undefined };
          return { ...bare, safeToRemove: isSafeToRemove(bare) };
        })
      : gathered;
    const worktrees = allWorktrees.filter((wt) => wt.safeToRemove === true);
    const skipped = allWorktrees.filter(isSkippedForUncommittedChanges);
    const agentSkipped = allWorktrees.filter(isSkippedForLiveAgent);
    // Last, and explicitly minus the two above, so no worktree can be counted
    // twice. Neither of them can currently claim an uncountable entry — both
    // probe `isSafeToRemove` on a zeroed copy, which an uncounted `ahead` still
    // fails — but making that exclusion structural means a change to either
    // predicate cannot silently produce a double report. See F-059.
    const uncountable = allWorktrees.filter(
      (wt) =>
        isHeldBackAsUncountable(wt) &&
        !skipped.includes(wt) &&
        !agentSkipped.includes(wt),
    );

    // Last of all, and minus every set above, so a worktree is under one heading.
    const canceledUnconfirmed = allWorktrees.filter(
      (wt) =>
        isCanceledButUnconfirmed(wt) &&
        !skipped.includes(wt) &&
        !agentSkipped.includes(wt) &&
        !uncountable.includes(wt),
    );

    // Last of all, for the same reason. The base is asked for once, and only when
    // something is under the heading: a branch with no live remote was counted
    // against the comparison base, so that is the one to name. A truthy `ahead`
    // guarantees it resolved (see `countAhead`).
    const unmerged = allWorktrees.filter(
      (wt) =>
        isHeldBackAsUnmerged(wt) &&
        !skipped.includes(wt) &&
        !agentSkipped.includes(wt) &&
        !uncountable.includes(wt) &&
        !canceledUnconfirmed.includes(wt),
    );
    const unmergedBase =
      unmerged.length > 0 ? await gitGetComparisonBase() : "";

    if (
      worktrees.length === 0 &&
      skipped.length === 0 &&
      agentSkipped.length === 0 &&
      uncountable.length === 0 &&
      canceledUnconfirmed.length === 0 &&
      unmerged.length === 0
    ) {
      spinner.succeed("No stale worktree branches found.");
      return;
    }

    // Nothing is removable, but something was held back. Reporting "none found"
    // here would hide exactly the worktrees this check exists to protect — and
    // a run that held everything back for want of a comparison base used to
    // reach the success line above and look identical to a clean sweep.
    if (worktrees.length === 0) {
      spinner.info("No stale worktree branches can be removed safely.");
      this.logHeldBack(
        skipped,
        agentSkipped,
        uncountable,
        canceledUnconfirmed,
        unmerged,
        unmergedBase,
      );
      return;
    }

    const count = worktrees.length;
    if (flags.force) {
      spinner.stop();
    } else {
      spinner.info(
        `Found ${chalk.bold(formatCount(count))} worktree ${count === 1 ? "branch that is" : "branches that are"} marked safe to remove.`,
      );
      worktrees.forEach((wt) => {
        this.log(`- ${wt.branchName} ${chalk.gray(`(${removalReason(wt)})`)}`);
      });
    }

    // Reported in both paths: --force means "do not ask me", not "do not tell
    // me". See CLEANUP-DATA-LOSS-PLAN §4.2.
    this.logHeldBack(
      skipped,
      agentSkipped,
      uncountable,
      canceledUnconfirmed,
      unmerged,
      unmergedBase,
    );

    // Only what the override swept past: removed here, but held back by the
    // agent-aware verdict. Without the flag that set is empty by construction,
    // and a worktree whose directory is gone is safe either way (`isSafeToRemove`
    // answers `pathExists` before it asks about a session), so neither is named.
    const carried = gathered.filter(
      (wt, i) =>
        worktrees.includes(allWorktrees[i]) &&
        wt.safeToRemove !== true &&
        hasLiveAgent(wt),
    );
    if (carried.length > 0) {
      this.logRemovingDespiteAgents(carried);
    }

    if (!flags.force) {
      const message = `Are you sure you want to delete ${count === 1 ? "it" : "them"}?`;
      // Deleting is the point of the run, so "no" would make it a no-op and is
      // not a default to take: a non-interactive run has to pass `--force`.
      if (
        !(await askConfirm(
          { message, default: false },
          {
            value: "confirmation to delete the stale worktrees",
            flag: "--force",
          },
        ))
      ) {
        return;
      }
    }

    // After the confirmation, so a declined run spawns no lookup — and before
    // the removal, because dropping git's record of a worktree takes these
    // entries out of Herdr's listing (D2).
    const closeSpaces = await this.resolveSpaceCloser();
    const removed = await gitRemoveWorktreesWithProgress(worktrees);

    // Only the entries the helper got through, never everything selected: a
    // worktree held back or one whose removal failed still has its checkout on
    // disk, and closing its space would be worse than leaving it open (D4).
    await closeSpaces(removed.map((worktree) => worktree.path));
  }
}
