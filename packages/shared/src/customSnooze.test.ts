import { describe, expect, it } from "vite-plus/test";
import { parseSnoozePhrase } from "./customSnooze.ts";

const reference = { now: "2026-12-18T01:10:00.000Z", timeZone: "America/Los_Angeles" };

describe("typed custom snooze", () => {
  it.each([
    [" in 45 MIN ", "2026-12-18T01:55:00.000Z"],
    ["tmr 3pm", "2026-12-18T23:00:00.000Z"],
    ["9:00 PM tomorrow", "2026-12-19T05:00:00.000Z"],
    ["next week", "2026-12-21T17:00:00.000Z"],
    ["next Wednesday at noon", "2026-12-23T20:00:00.000Z"],
    ["tomorrow at 03:30", "2026-12-18T11:30:00.000Z"],
    ["2027-01-12T09:30+05:30", "2027-01-12T04:00:00.000Z"],
    ["2027-01-12 09:30", "2027-01-12T17:30:00.000Z"],
  ])("resolves %s against the saved timezone and submission time", (text, snoozedUntil) => {
    expect(parseSnoozePhrase({ text, ...reference })).toEqual({ kind: "resolved", snoozedUntil });
  });

  it.each(["today at 9am", "in -2 hours", "2027-02-30", "2027-01-12T25:00Z"])(
    "rejects %s without handing it to Luna",
    (text) => {
      expect(parseSnoozePhrase({ text, ...reference })).toEqual({ kind: "invalid" });
    },
  );

  it("does not guess the time during a skipped DST hour", () => {
    expect(
      parseSnoozePhrase({
        text: "tomorrow at 2:30am",
        now: "2027-03-13T18:00:00.000Z",
        timeZone: reference.timeZone,
      }),
    ).toEqual({ kind: "invalid" });
  });

  it("distinguishes a phrase it does not know from one it can reject", () => {
    expect(parseSnoozePhrase({ text: "the first business day in March", ...reference })).toEqual({
      kind: "unrecognized",
    });
  });
});
