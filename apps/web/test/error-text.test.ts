import { describe, expect, it } from "vitest";
import { errorText } from "../src/ui/SafetyGate.js";

describe("errorText", () => {
  it("says plainly that an expired saved sign-in ended, instead of a vague failure", () => {
    expect(errorText("unauthorized")).toBe("Your sign-in ended. Please sign in again.");
    expect(errorText("invalid_token")).toBe("Your sign-in ended. Please sign in again.");
  });

  it("keeps the existing messages and the general fallback", () => {
    expect(errorText("rate_limited")).toBe("Too many tries. Please wait a while.");
    expect(errorText("something_else")).toBe("Something went wrong. Please try again.");
  });
});
