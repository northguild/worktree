import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orderOwnersByLatestMerge, showOwnerLocations } from "./owner-order";

// The owners' list as about.mdx renders it (OwnerCards.astro): one item per owner, each with its location line.
function ownerList(): HTMLElement {
  document.body.innerHTML = `<ul data-repos="northguild/gmt northguild/worktree">
    <li data-login="baldurpan"><p class="location">Ísafjörður, Iceland</p></li>
    <li data-login="craig-o-curtis"><p class="location">Finland</p></li>
  </ul>`;
  return document.querySelector("ul") as HTMLElement;
}

const logins = (list: HTMLElement) =>
  Array.from(list.children, (item) => (item as HTMLElement).dataset.login);

/** Answers each GitHub path from `replies`; any other path is a 404. */
function github(replies: Record<string, unknown>) {
  return vi.fn(async (url: string) => {
    const path = url.replace("https://api.github.com/", "");
    return path in replies
      ? new Response(JSON.stringify(replies[path]))
      : new Response("", { status: 404 });
  });
}

/** The search for an owner's merged pull requests in the list's two repos. */
const merged = (login: string) =>
  `search/issues?q=${encodeURIComponent(
    `is:pr is:merged author:${login} repo:northguild/gmt repo:northguild/worktree`,
  )}&sort=updated&order=desc&per_page=10`;

/** A search reply listing pull requests merged at `times`. */
const reply = (...times: (string | null)[]) => ({
  items: times.map((merged_at) => ({ pull_request: { merged_at } })),
});

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("orderOwnersByLatestMerge", () => {
  it("puts the owner merged last first, from the latest of each owner's merges", async () => {
    vi.stubGlobal(
      "fetch",
      github({
        [merged("baldurpan")]: reply(
          "2026-12-18T10:00:00Z",
          "2026-12-20T10:00:00Z",
          null,
        ),
        [merged("craig-o-curtis")]: reply("2026-12-21T09:00:00Z"),
      }),
    );
    const list = ownerList();
    await orderOwnersByLatestMerge(list);
    expect(logins(list)).toEqual(["craig-o-curtis", "baldurpan"]);
  });

  it("asks one search per owner, and nothing when the list names no repo", async () => {
    const fetch = github({});
    vi.stubGlobal("fetch", fetch);
    const list = ownerList();
    await orderOwnersByLatestMerge(list);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `https://api.github.com/${merged("baldurpan")}`,
      `https://api.github.com/${merged("craig-o-curtis")}`,
    ]);
    fetch.mockClear();
    list.dataset.repos = "";
    await orderOwnersByLatestMerge(list);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves the order as it is while focus is inside the list, since moving an item drops it", async () => {
    vi.stubGlobal(
      "fetch",
      github({
        [merged("craig-o-curtis")]: reply("2026-12-27T10:00:00Z"),
      }),
    );
    const list = ownerList();
    const first = list.firstElementChild as HTMLElement;
    first.tabIndex = 0;
    first.focus();
    await orderOwnersByLatestMerge(list);
    expect(logins(list)).toEqual(["baldurpan", "craig-o-curtis"]);
    expect(document.activeElement).toBe(first);
  });

  it("leaves the order as it is when one owner's search goes unanswered or comes back incomplete", async () => {
    vi.stubGlobal(
      "fetch",
      github({ [merged("craig-o-curtis")]: reply("2026-12-27T10:00:00Z") }),
    );
    const list = ownerList();
    await orderOwnersByLatestMerge(list);
    expect(logins(list)).toEqual(["baldurpan", "craig-o-curtis"]);

    sessionStorage.clear();
    vi.stubGlobal(
      "fetch",
      github({
        [merged("baldurpan")]: {
          ...reply("2026-12-20T10:00:00Z"),
          incomplete_results: true,
        },
        [merged("craig-o-curtis")]: reply("2026-12-27T10:00:00Z"),
      }),
    );
    await orderOwnersByLatestMerge(list);
    expect(logins(list)).toEqual(["baldurpan", "craig-o-curtis"]);
  });

  it("leaves the order as it is when GitHub does not answer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const list = ownerList();
    await orderOwnersByLatestMerge(list);
    expect(logins(list)).toEqual(["baldurpan", "craig-o-curtis"]);
  });
});

describe("showOwnerLocations", () => {
  it("shows each profile's current location, and hides the line of a profile with none", async () => {
    vi.stubGlobal(
      "fetch",
      github({
        "users/craig-o-curtis": { location: "Espoo, Finland" },
        "users/baldurpan": { location: null },
      }),
    );
    const list = ownerList();
    await showOwnerLocations(list);
    const lines = list.querySelectorAll<HTMLElement>(".location");
    expect(lines[0].hidden).toBe(true);
    expect([lines[1].textContent, lines[1].hidden]).toEqual([
      "Espoo, Finland",
      false,
    ]);
  });

  it("keeps the built location when GitHub does not answer, and asks once a session", async () => {
    const fetch = github({
      "users/craig-o-curtis": { location: "Espoo, Finland" },
    });
    vi.stubGlobal("fetch", fetch);
    await showOwnerLocations(ownerList());
    const list = ownerList();
    await showOwnerLocations(list);
    expect(list.querySelectorAll(".location")[0].textContent).toBe(
      "Ísafjörður, Iceland",
    );
    expect(list.querySelectorAll(".location")[1].textContent).toBe(
      "Espoo, Finland",
    );
    expect(
      fetch.mock.calls.filter(([url]) => url.endsWith("users/craig-o-curtis")),
    ).toHaveLength(1);
  });
});
