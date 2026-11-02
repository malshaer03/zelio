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
}

export const COLUMNS: ColumnConfig[] = [
  {
    id: "todo",
    label: "To Do",
    icon: CircleDashed,
    states: ["proposed", "todo", "queued"],
    empty: "Nothing queued for an agent.",
  },
  {
    id: "in_progress",
    label: "In Progress",
    icon: CircleDot,
    states: ["in_progress"],
    empty: "No agent is running.",
  },
  {
    id: "blocked",
    label: "Blocked",
    icon: CircleAlert,
    states: ["blocked"],
    empty: "Nothing needs you.",
  },
  {
    id: "review",
    label: "Review",
    icon: Eye,
    states: ["review"],
    empty: "No diffs waiting.",
  },
  {
    id: "done",
    label: "Complete",
    icon: CircleCheck,
    states: ["done"],
    empty: "Nothing merged yet.",
  },
];

export function columnForState(state: State): ColumnConfig | undefined {
  return COLUMNS.find((column) => column.states.includes(state));
}
