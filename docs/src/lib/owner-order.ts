// Copied from northguild/northguild.dev, apps/site/src/scripts/owner-order.ts at commit 897911e8 (#398), so the About
// pages order and show the owners the same way. One change: the merge times come from one search per owner, not from
// each repo's 30 latest closed pull requests, which GitHub sends whole, about 2 MB for three repos against 30 KB.

// Puts the owner whose pull request was merged most recently, in any of the
// listed repos, first in the About page's "Who we are" list. Pull requests by
// anyone else do not count. The page asks GitHub in the browser because this
// site only rebuilds when its own repo changes: an order fixed at build time
// would go stale on every merge in GMT or worktree. Until GitHub answers, or
// if it never does, the random order the page drew stays. Each owner's
// location is read from their profile the same way.

interface SearchReply {
  incomplete_results?: boolean;
  items: { pull_request?: { merged_at: string | null } }[];
}

/** The latest merge time per login, among the logins asked about, or null
    when any owner's search goes unanswered: the one who did get an answer
    would go first for that reason alone. */
async function latestMerges(
  repos: string[],
  logins: string[],
): Promise<Map<string, string> | null> {
  const answers = await Promise.all(
    logins.map((login) => mergeTimes(login, repos)),
  );
  if (answers.some((times) => times === null)) return null;
  const latest = new Map<string, string>();
  answers.forEach((times, i) => {
    for (const time of times ?? []) {
      // RFC 3339 times in UTC with the same precision compare as text.
      if (time > (latest.get(logins[i]) ?? "")) latest.set(logins[i], time);
    }
  });
  return latest;
}

/** GitHub's reply to `path`, cut down by `pick`, or null. A reply is kept
    for the session: GitHub allows 10 unsigned searches a minute and 60 other
    requests an hour per address, and the page asks two of each. */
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

/** When the login's 10 most recently updated merged pull requests in `repos`
    were merged, or null when GitHub does not answer in full. The search API
    cannot sort by merge time, and a merge updates a pull request, so the
    latest merge is nearly always among them. It drops out only if 10 older
    merged pull requests are updated after it (a comment, a label, a bot
    note), and then that owner can be listed second when they should be
    first: a wrong order, never a wrong fact. */
async function mergeTimes(
  login: string,
  repos: string[],
): Promise<string[] | null> {
  // Without a repo the search would cover all of GitHub.
  if (repos.length === 0) return [];
  const query = ["is:pr", "is:merged", `author:${login}`]
    .concat(repos.map((repo) => `repo:${repo}`))
    .join(" ");
  return fromGitHub(
    `search/issues?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=10`,
    (body) =>
      body !== null &&
      typeof body === "object" &&
      Array.isArray((body as SearchReply).items) &&
      // A search that ran out of time may have missed the latest merge.
      (body as SearchReply).incomplete_results !== true
        ? // Only what the order needs.
          (body as SearchReply).items.flatMap(
            (item) => item.pull_request?.merged_at ?? [],
          )
        : null,
  );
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
  if (latest === null || latest.size === 0) return;
  // Moving an item drops the focus inside it, so a reader tabbing through the cards keeps the order they see.
  if (list.contains(document.activeElement)) return;
  const ordered = [...items].sort((a, b) =>
    (latest.get(b.dataset.login ?? "") ?? "").localeCompare(
      latest.get(a.dataset.login ?? "") ?? "",
    ),
  );
  if (ordered.some((item, i) => item !== items[i])) list.append(...ordered);
}
