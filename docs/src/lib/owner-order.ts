// Copied from northguild/northguild.dev, apps/site/src/scripts/owner-order.ts at commit 897911e8 (#398), unedited below
// this comment, so the About pages order and show the owners the same way.

// Puts the owner whose pull request was merged most recently, in any of the
// listed repos, first in the About page's "Who we are" list. Pull requests by
// anyone else do not count. The page asks GitHub in the browser because this
// site only rebuilds when its own repo changes: an order fixed at build time
// would go stale on every merge in GMT or worktree. Until GitHub answers, or
// if it never does, the random order the page drew stays. Each owner's
// location is read from their profile the same way.

interface PullRequest {
  merged_at: string | null;
  user: { login: string } | null;
}

/** The latest merge time per login, among the logins asked about. */
async function latestMerges(
  repos: string[],
  logins: string[],
): Promise<Map<string, string>> {
  const latest = new Map<string, string>();
  const pages = await Promise.all(repos.map(closedPullRequests));
  for (const pull of pages.flat()) {
    const login = pull.user?.login;
    if (!login || !pull.merged_at || !logins.includes(login)) continue;
    // RFC 3339 times in UTC with the same precision compare as text.
    if (pull.merged_at > (latest.get(login) ?? "")) {
      latest.set(login, pull.merged_at);
    }
  }
  return latest;
}

/** GitHub's reply to `path`, cut down by `pick`, or null. A reply is kept
    for the session: GitHub allows 60 unsigned requests an hour per address,
    and the page asks five each time it is shown. */
async function fromGitHub<T>(
  path: string,
  pick: (body: unknown) => T | null,
): Promise<T | null> {
  const key = `northguild.github.${path}`;
  try {
    const kept = sessionStorage.getItem(key);
    if (kept) return JSON.parse(kept) as T;
  } catch {}
  try {
    const response = await fetch(`https://api.github.com/${path}`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) return null;
    const value = pick(await response.json());
    if (value === null) return null;
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {}
    return value;
  } catch {
    return null;
  }
}

/** The repo's 30 most recently updated closed pull requests, or none. */
async function closedPullRequests(repo: string): Promise<PullRequest[]> {
  const pulls = await fromGitHub(
    `repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30`,
    (body) =>
      Array.isArray(body)
        ? // Only what the order needs.
          (body as PullRequest[]).map((pull) => ({
            merged_at: pull.merged_at,
            user: pull.user ? { login: pull.user.login } : null,
          }))
        : null,
  );
  return pulls ?? [];
}

/** Each owner's location as their GitHub profile has it now. The page is
    built with the one it had then, which stays if GitHub does not answer;
    a profile with no location hides the line. */
export async function showOwnerLocations(list: HTMLElement): Promise<void> {
  const items = Array.from(list.querySelectorAll<HTMLElement>("[data-login]"));
  await Promise.all(
    items.map(async (item) => {
      const login = item.dataset.login ?? "";
      const line = item.querySelector<HTMLElement>(".location");
      const profile = await fromGitHub(`users/${login}`, (body) =>
        body !== null && typeof body === "object" && "location" in body
          ? { location: typeof body.location === "string" ? body.location : "" }
          : null,
      );
      if (!line || !profile) return;
      line.textContent = profile.location;
      line.hidden = profile.location === "";
    }),
  );
}

export async function orderOwnersByLatestMerge(
  list: HTMLElement,
): Promise<void> {
  const repos = (list.dataset.repos ?? "").split(" ").filter(Boolean);
  const items = Array.from(list.querySelectorAll<HTMLElement>("[data-login]"));
  const logins = items.map((item) => item.dataset.login ?? "");
  const latest = await latestMerges(repos, logins);
  if (latest.size === 0) return;
  // Moving an item drops the focus inside it, so a reader tabbing through the cards keeps the order they see.
  if (list.contains(document.activeElement)) return;
  const ordered = [...items].sort((a, b) =>
    (latest.get(b.dataset.login ?? "") ?? "").localeCompare(
      latest.get(a.dataset.login ?? "") ?? "",
    ),
  );
  if (ordered.some((item, i) => item !== items[i])) list.append(...ordered);
}
