import { AlertTriangle, CircleDot, Eye, LoaderCircle, PackageCheck } from "lucide-react";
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
   * Whether this column carries standing instructions injected into runs. Only
   * In Progress does: it is the only column a run starts from, and a prompt
   * saved anywhere else would be a setting that quietly does nothing.
   */
  workflow: boolean;
}

export const COLUMNS: ColumnConfig[] = [
  {
    id: "todo",
    label: "To Do",
    icon: CircleDot,
    states: ["proposed", "todo", "queued"],
    empty: "Nothing queued for an agent.",
    workflow: false,
  },
  {
    id: "in_progress",
    label: "In Progress",
    icon: LoaderCircle,
    states: ["in_progress"],
    empty: "No agent is running.",
    workflow: true,
  },
  {
    id: "blocked",
    label: "Blocked",
    icon: AlertTriangle,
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
    label: "Done",
    icon: PackageCheck,
    states: ["done"],
    empty: "Nothing merged yet.",
    workflow: false,
  },
];

export function columnForState(state: State): ColumnConfig | undefined {
  return COLUMNS.find((column) => column.states.includes(state));
}
