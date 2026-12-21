import { describe, expect, it } from "vitest";
import { reactExeVite } from "../src/utils/vite-config";

describe("reactExeVite", () => {
  it("defines process.env and global shims (issue #1 class of errors)", () => {
    const cfg = reactExeVite().config();
    expect(cfg.define["process.env"]).toBe("{}");
    expect(cfg.define.global).toBe("globalThis");
  });
  it("excludes react-exe from optimizeDeps pre-bundling", () => {
    expect(reactExeVite().config().optimizeDeps.exclude).toContain("react-exe");
  });
});
