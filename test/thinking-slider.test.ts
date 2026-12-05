// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THINKING_LEVELS } from "../src/run/thinking.js";
import { ThinkingSlider, effortLevelsFor } from "../src/web/components/thinking-slider.js";

const trigger = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label^="Planner effort:"]');
const panel = () => document.querySelector<HTMLElement>('[role="dialog"]');
const track = () => document.querySelector<HTMLInputElement>('input[type="range"]');
const stops = () => track()?.dataset.levels?.split(",") ?? [];

const click = (element: Element) => {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

/** Moves the slider the way a drag or an arrow key does: a new value and an input event. */
const slide = (index: number) => {
  const input = track()!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, String(index));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the effort slider", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = (props: Partial<Parameters<typeof ThinkingSlider>[0]> = {}) => {
    const onChange = vi.fn();
    act(() => {
      root.render(
        createElement(ThinkingSlider, { value: "high", defaultValue: "high", onChange, ...props }),
      );
    });
    return onChange;
  };

  it("names the level on the chip and opens a slider with one stop per level, in order", () => {
    mount();
    expect(trigger()?.textContent).toBe("High");
    expect(panel()).toBeNull();

    click(trigger()!);

    expect(stops()).toEqual([...THINKING_LEVELS]);
    expect(track()?.value).toBe(String(THINKING_LEVELS.indexOf("high")));
    expect(track()?.getAttribute("aria-valuetext")).toBe("High");
    expect(panel()?.textContent).toContain("Thinks it through before acting.");
  });

  it("changes the level once per stop moved, and stays open while sliding", () => {
    const onChange = mount();
    click(trigger()!);

    slide(THINKING_LEVELS.indexOf("max"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("max");
    expect(panel()).not.toBeNull();
  });

  it("runs from Faster to Smarter, with a drawn track behind the slider", () => {
    mount();
    click(trigger()!);

    expect(panel()?.textContent).toContain("Faster");
    expect(panel()?.textContent).toContain("Smarter");
    expect(panel()?.querySelector("canvas")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("offers only the levels a harness runs, and shows a folded level on the stop it runs as", () => {
    expect(effortLevelsFor("claude")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortLevelsFor("codex")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortLevelsFor("pi")).toEqual([...THINKING_LEVELS]);

    mount({ value: "minimal", levels: effortLevelsFor("claude") });
    expect(trigger()?.textContent).toBe("Low");
    click(trigger()!);
    expect(stops()).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(track()?.value).toBe("0");
  });

  it("closes on Escape without letting the dialog behind it hear the key, and on a press outside", () => {
    mount();
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    click(trigger()!);

    act(() => {
      track()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(panel()).toBeNull();
    expect(heard).not.toHaveBeenCalled();
    document.removeEventListener("keydown", heard);

    click(trigger()!);
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(panel()).toBeNull();
  });

  it("resets to the board default and closes", () => {
    const onChange = mount({ value: "max", defaultValue: "high" });
    click(trigger()!);

    click(document.querySelector('[aria-label="Reset to High"]')!);

    expect(onChange).toHaveBeenCalledWith("high");
    expect(panel()).toBeNull();
  });

  it("opens nothing when disabled, and opens upward from a footer", () => {
    mount({ disabled: true });
    click(trigger()!);
    expect(panel()).toBeNull();

    mount();
    click(trigger()!);
    expect(panel()?.className).toContain("bottom-full");
  });
});
