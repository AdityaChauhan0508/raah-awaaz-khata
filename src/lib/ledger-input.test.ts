import { describe, expect, it, vi } from "vitest";
import { audioInput, listenInput, withinDeadline } from "./ledger-input";

describe("voice safety", () => {
  it("text is limited to 300 characters", () => {
    expect(listenInput.safeParse({ text: "a".repeat(300) }).success).toBe(true);
    expect(listenInput.safeParse({ text: "a".repeat(301) }).success).toBe(false);
  });
  it("audio is limited to 2 MiB decoded", () => {
    expect(audioInput.safeParse({ audio: btoa("a".repeat(2 * 1024 * 1024)), mimeType: "audio/webm;codecs=opus" }).success).toBe(true);
    expect(audioInput.safeParse({ audio: btoa("a".repeat(2 * 1024 * 1024 + 1)), mimeType: "audio/webm" }).success).toBe(false);
  });
  it("rejects non-audio MIME types and malformed base64", () => {
    expect(audioInput.safeParse({ audio: "YWFhYWFhYWFh", mimeType: "text/html" }).success).toBe(false);
    expect(audioInput.safeParse({ audio: "invalid audio!", mimeType: "audio/webm" }).success).toBe(false);
  });
  it("requests time out at 15 seconds", async () => {
    vi.useFakeTimers();
    try {
      const result = withinDeadline(new Promise<never>(() => {}));
      const rejected = expect(result).rejects.toThrow("Request timed out");
      await vi.advanceTimersByTimeAsync(15_000);
      await rejected;
    } finally { vi.useRealTimers(); }
  });
});