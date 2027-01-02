import { describe, expect, it } from "vitest";
import {
  shouldTolerateStreamError,
  streamingDisplay,
  tolerateInstantiateError,
} from "../src/utils/streaming";

describe("streaming tolerance", () => {
  it("tolerates compile/import errors only while streaming", () => {
    expect(shouldTolerateStreamError(true, "compile")).toBe(true);
    expect(shouldTolerateStreamError(true, "import")).toBe(true);
    expect(shouldTolerateStreamError(false, "compile")).toBe(false);
  });

  it("never tolerates security errors", () => {
    expect(shouldTolerateStreamError(true, "security")).toBe(false);
    expect(tolerateInstantiateError(true, "security")).toBe(false);
  });

  it("tolerates instantiate-time runtime errors mid-stream", () => {
    expect(tolerateInstantiateError(true, "runtime")).toBe(true);
    expect(tolerateInstantiateError(false, "runtime")).toBe(false);
  });

  it("shows last-good when available, placeholder otherwise", () => {
    expect(streamingDisplay(true, "compile", true)).toBe("last-good");
    expect(streamingDisplay(true, "compile", false)).toBe("placeholder");
    expect(streamingDisplay(true, "security", true)).toBe("error");
    expect(streamingDisplay(false, "compile", true)).toBe("error");
  });
});
