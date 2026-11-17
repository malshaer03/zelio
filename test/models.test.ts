import { describe, expect, it } from "vitest";

import { modelFitsHarness } from "../src/run/harnesses.js";
import { parseModelList } from "../src/run/models.js";

describe("model list parsing", () => {
  it("reads Pi's provider and model columns without collapsing a provider's models", () => {
    expect(
      parseModelList(
        [
          "provider    model                       context  max-out  thinking  images",
          "deepseek    deepseek-flash              1M       384K     yes       yes",
          "deepseek    deepseek-v4-pro             1M       384K     yes       no",
          "google      gemini-2.5-pro              1M       65.5K    yes       yes",
          "openrouter  google/gemini-2.5-pro       1M       65.5K    yes       yes",
          "deepseek    deepseek-flash              1M       384K     yes       yes",
        ].join("\n"),
      ),
    ).toEqual([
      "deepseek/deepseek-flash",
      "deepseek/deepseek-v4-pro",
      "google/gemini-2.5-pro",
      "openrouter/google/gemini-2.5-pro",
    ]);
  });

  it("handles terminal styling, CRLF, and blank rows", () => {
    expect(
      parseModelList("\u001b[1mprovider model context\u001b[0m\r\n\r\nopenai gpt-4.1 1M\r\n"),
    ).toEqual(["openai/gpt-4.1"]);
  });

  it("keeps plain IDs and ID-first wrapper output compatible", () => {
    expect(
      parseModelList("\nclaude-sonnet-4\ncustom/model extra metadata\nclaude-sonnet-4\n"),
    ).toEqual(["claude-sonnet-4", "custom/model"]);
  });

  it.each([
    "",
    "provider model context max-out thinking images\n",
    "No models available. Use /login to authenticate.\nThen use /model to select a model.",
    'No models matching "missing"',
  ])("does not turn an empty catalog or guidance into model options: %s", (output) => {
    expect(parseModelList(output)).toEqual([]);
  });
});

describe("model fit on a harness", () => {
  const claude = ["fable", "opus", "sonnet", "haiku"];
  const pi = ["anthropic/claude-haiku-5-5", "kilo/bar"];

  it("accepts a Claude alias and a full Claude id, and rejects another vendor's model", () => {
    expect(modelFitsHarness("claude", "sonnet", claude)).toBe(true);
    expect(modelFitsHarness("claude", "claude-sonnet-4-5", claude)).toBe(true);
    expect(modelFitsHarness("claude", "gpt-6.1-terra", claude)).toBe(false);
  });

  it("accepts Pi's listed provider/id exactly, and a bare id by its suffix", () => {
    expect(modelFitsHarness("pi", "anthropic/claude-haiku-5-5", pi)).toBe(true);
    expect(modelFitsHarness("pi", "claude-haiku-5-5", pi)).toBe(true);
    expect(modelFitsHarness("pi", "kilo/foo", pi)).toBe(false);
  });

  it("passes an empty model or an unknown list", () => {
    expect(modelFitsHarness("pi", "", pi)).toBe(true);
    expect(modelFitsHarness("pi", "anything", [])).toBe(true);
  });
});
