import type { State } from "../lib/api";

export interface ColumnConfig {
  /** Column key, also the `data-column` accent selector. */
  id: "todo" | "in_progress" | "blocked" | "review" | "done";
  label: string;
  /** States this column renders, in display order. */
  states: State[];
  empty: string;
}

export const COLUMNS: ColumnConfig[] = [
  {
    id: "todo",
    label: "To Do",
    states: ["proposed", "todo", "queued"],
    empty: "Nothing queued for an agent.",
  },
  {
    id: "in_progress",
    label: "In Progress",
    states: ["in_progress"],
    empty: "No agent is running.",
  },
  {
    id: "blocked",
    label: "Blocked",
    states: ["blocked"],
    empty: "Nothing needs you.",
  },
  {
    id: "review",
    label: "Review",
    states: ["review"],
    empty: "No diffs waiting.",
  },
  {
    id: "done",
    label: "Done",
    states: ["done"],
    empty: "Nothing merged yet.",
  },
];

export function columnForState(state: State): ColumnConfig | undefined {
  return COLUMNS.find((column) => column.states.includes(state));
}
