import { CircleAlert, CircleCheck, CircleDashed, CircleDot, Eye } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { State } from "../lib/api";

export interface ColumnConfig {
  /** Column key, also the `data-column` accent selector. */
  id: "todo" | "in_progress" | "blocked" | "review" | "done";
  label: string;
  icon: LucideIcon;
  /** States this column renders, in display order. */
  states: State[];
  empty: string;
  /**
   * Whether this column starts agent runs and therefore carries standing
   * instructions. Only In Progress does: the other columns would be settings
   * that quietly do nothing.
   */
  workflow: boolean;
}

export const COLUMNS: ColumnConfig[] = [
  {
    id: "todo",
    label: "To Do",
    icon: CircleDashed,
    states: ["proposed", "todo", "queued"],
    empty: "Nothing queued for an agent.",
    workflow: false,
  },
  {
    id: "in_progress",
    label: "In Progress",
    icon: CircleDot,
    states: ["in_progress", "handed_off"],
    empty: "No agent is running.",
    workflow: true,
  },
  {
    id: "blocked",
    label: "Blocked",
    icon: CircleAlert,
    states: ["blocked"],
    empty: "Nothing needs you.",
    workflow: false,
  },
  {
    id: "review",
    label: "Review",
    icon: Eye,
    states: ["review"],
    empty: "No diffs waiting.",
    workflow: false,
  },
  {
    id: "done",
    label: "Complete",
    icon: CircleCheck,
    states: ["done"],
    empty: "Nothing merged yet.",
    workflow: false,
  },
];

export function columnForState(state: State): ColumnConfig | undefined {
  return COLUMNS.find((column) => column.states.includes(state));
}
