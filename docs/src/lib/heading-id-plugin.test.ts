import { describe, expect, it } from "vitest";
import {
  commentId,
  type HeadingIdNode,
  headingAfter,
} from "./heading-id-plugin";

const text = (value: string): HeadingIdNode => ({ type: "text", value });
const h2: HeadingIdNode = { type: "element", tagName: "h2" };

describe("commentId (#398)", () => {
  it("reads the id from a heading-id comment", () => {
    expect(commentId("/* heading-id: support-us */", "about.mdx")).toBe(
      "support-us",
    );
  });
  it("ignores any other expression", () => {
    expect(commentId("/* a note */", "about.mdx")).toBeNull();
    expect(commentId("1 + 1", "about.mdx")).toBeNull();
  });
  it("rejects an id that is not lower-case words with hyphens", () => {
    expect(() =>
      commentId("/* heading-id: Support Us */", "about.mdx"),
    ).toThrow(/not lower-case/);
  });
});

describe("headingAfter (#398)", () => {
  it("finds the heading below, skipping blank text", () => {
    expect(headingAfter([text("x"), text("\n"), h2], 0, "a", "f")).toBe(h2);
  });
  it("throws when something else follows", () => {
    expect(() =>
      headingAfter([text("x"), { type: "element", tagName: "p" }], 0, "a", "f"),
    ).toThrow(/no heading/);
    expect(() => headingAfter([text("x")], 0, "a", "f")).toThrow(/no heading/);
  });
});
