// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THINKING_LEVELS, type ThinkingLevel } from "../src/run/thinking.js";
import { ThinkingSlider } from "../src/web/components/thinking-slider.js";

/** The row a level is called by, which is the level's own name capitalised. */
const label = (level: ThinkingLevel): string => level.charAt(0).toUpperCase() + level.slice(1);

const labels = THINKING_LEVELS.map(label);

const trigger = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label^="Planner effort:"]');
const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map(
    (row) => row.textContent,
  );
const checked = () => [
  ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"][aria-checked="true"]'),
];
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (item) => item.textContent === name,
  );

const click = (element: Element) => {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const escape = () => {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
};

const pointerOutside = () => {
  act(() => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
};

describe("the planner effort control", () => {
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
        createElement(ThinkingSlider, {
          value: "high",
          defaultValue: "high",
          onChange,
          ...props,
        }),
      );
    });
    return onChange;
  };

  const open = () => {
    mount();
    const button = trigger();
    if (!button) throw new Error("no effort trigger");
    click(button);
  };

  it("lists every level in order, with the current one checked", () => {
    open();

    expect(rows()).toEqual(labels);
    expect(checked()).toHaveLength(1);
    expect(checked()[0]?.textContent).toBe("High");
  });

  it("picks a level with one change and closes the list", () => {
    const onChange = mount();
    click(trigger()!);

    const max = row("Max");
    if (!max) throw new Error("no Max row");
    click(max);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("max");
    expect(menu()).toBeNull();
  });

  it("closes on Escape and on a press outside", () => {
    open();
    escape();
    expect(menu()).toBeNull();

    click(trigger()!);
    expect(menu()).not.toBeNull();
    pointerOutside();
    expect(menu()).toBeNull();
  });

  it("opens no list at all when the trigger is disabled", () => {
    mount({ disabled: true });

    expect(trigger()?.disabled).toBe(true);
    click(trigger()!);

    expect(menu()).toBeNull();
  });

  it("holds the levels and one reset row, and nothing else", () => {
    open();
    const panel = menu()!;

    // The rows and nothing else: no title, no caption under the choice, no
    // Low/Max scale and no footnote about the ticket's own profile.
    expect(panel.textContent).toBe(`${labels.join("")}Reset to High`);

    const reset = panel.querySelector<HTMLElement>('[aria-label="Reset to High"]');
    expect(reset?.textContent?.trim()).toBe("Reset to High");
    expect(rows()).toHaveLength(THINKING_LEVELS.length);
  });

  it("resets to the board default from that row", () => {
    const onChange = mount({ value: "max", defaultValue: "high" });
    click(trigger()!);

    const reset = menu()?.querySelector<HTMLElement>('[aria-label="Reset to High"]');
    if (!reset) throw new Error("no reset row");
    click(reset);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("high");
    expect(menu()).toBeNull();
  });

  it("opens upward and scrolls rather than overflowing the dialog", () => {
    open();
    const panel = menu()!;

    // `bottom-full` pins the list above the chip it belongs to.
    expect(panel.className).toContain("bottom-full");
    expect(panel.className).toContain("max-h-60");
    expect(panel.className).toContain("overflow-y-auto");
  });
});
