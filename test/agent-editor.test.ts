// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StageWorkflow } from "../src/run/workflow.js";
import { Column } from "../src/web/components/column.js";
import { COLUMNS } from "../src/web/components/columns.js";

const workflow = (): StageWorkflow => ({ checks: [], notes: "", askFirst: [] });
const click = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
describe("editing agents from In Progress's column menu", () => {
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
  it("opens Edit agents only from In Progress", () => {
    const onEditAgent = vi.fn();
    const column = COLUMNS.find((item) => item.id === "in_progress")!;
    act(() =>
      root.render(
        createElement(Column, {
          column,
          cards: [],
          runStatuses: {},
          comments: {},
          onSelect: () => undefined,
          onNewTask: () => undefined,
          onMove: () => undefined,
          workflow: workflow(),
          onEditWorkflow: () => undefined,
          onEditAgent,
        }),
      ),
    );
    click(document.querySelector('button[aria-label="In Progress options"]')!);
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent?.trim() === "Edit agents",
    )!;
    click(item);
    expect(onEditAgent).toHaveBeenCalledOnce();
  });
});
