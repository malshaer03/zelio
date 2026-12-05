import { ChevronDown } from "lucide-react";

import { THINKING_LEVELS, type ThinkingLevel } from "../../run/thinking.js";
import { HarnessIcon } from "./harness-icon";
import { modelLabel } from "./model-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** The chip's model when nothing says which one the harness will pick. */
export const HARNESS_CHOICE = "Harness choice";

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * One chip for what the planner runs on: harness, model and effort.
 *
 * The chip shows all three; the menu holds one submenu for each. The empty
 * model row is "no override": it sends no model, so a later change to the board,
 * profile or harness default is followed. It is labelled with what that resolves
 * to now, and a listed model it resolves to is not listed again. A value the
 * harness no longer lists stays as its own row so the chip never claims a model
 * nobody chose.
 */
export function PlannerPicker({
  harness,
  harnesses,
  onHarnessChange,
  model,
  models,
  onModelChange,
  effort,
  defaultEffort,
  onEffortChange,
  disabled = false,
  subject = "Planner",
  defaultModelLabel,
}: {
  harness: string;
  harnesses: readonly { id: string; label: string }[];
  onHarnessChange: (harness: string) => void;
  /** The chosen model id; empty means the harness default. */
  model: string;
  /** Undefined while discovery is pending; an empty list means it finished without models. */
  models: readonly string[] | undefined;
  onModelChange: (model: string) => void;
  effort: ThinkingLevel;
  defaultEffort: ThinkingLevel;
  onEffortChange: (level: ThinkingLevel) => void;
  disabled?: boolean;
  subject?: string;
  defaultModelLabel?: string;
}) {
  const harnessName = harnesses.find((item) => item.id === harness)?.label ?? harness;
  const resolved = defaultModelLabel?.trim() ?? "";
  // A saved model equal to what the empty row resolves to is the same row.
  const selected = model && model === resolved ? "" : model;
  const shown = selected || resolved;
  const modelName = shown ? modelLabel(shown) : HARNESS_CHOICE;
  const available = models ?? [];
  const rows = [
    "",
    ...(selected && !available.includes(selected) ? [selected] : []),
    ...available.filter((id) => id !== resolved),
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`${subject}: ${harnessName}, ${shown ? `${shown} model` : "harness's choice of model"}, ${effort} effort`}
        title={shown || "Model chosen by the harness"}
        data-harness={harness}
        data-model={model}
        className="flex max-w-[16rem] shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
      >
        <HarnessIcon harness={harness} className="size-3.5 shrink-0" />
        <span className="truncate">{harnessName}</span>
        <span className="truncate text-ink-faint">{`· ${modelName}`}</span>
        <span className="text-ink-faint">{`· ${effort}`}</span>
        <ChevronDown className="size-3.5 shrink-0 text-ink-faint" strokeWidth={2} />
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-60">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            Harness <span className="truncate text-ink-faint">{harnessName}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={4}>
            <DropdownMenuRadioGroup value={harness} onValueChange={onHarnessChange}>
              {harnesses.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id} data-harness={item.id}>
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            Model <span className="truncate text-ink-faint">{modelName}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={4} className="w-64">
            <DropdownMenuRadioGroup value={selected} onValueChange={onModelChange}>
              {rows.map((id) => (
                <DropdownMenuRadioItem
                  key={id || "inherited"}
                  value={id}
                  data-model={id}
                  data-resolves={id ? undefined : resolved}
                  title={id ? undefined : "Follows the default if it changes"}
                >
                  {id || resolved || "Chosen by the harness"}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {models === undefined ? (
              <p role="status" className="px-2 py-1 text-[11.5px] leading-snug text-ink-faint">
                Loading models…
              </p>
            ) : models.length === 0 ? (
              <p className="px-2 py-1 text-[11.5px] leading-snug text-ink-faint">
                No models available from this harness.
              </p>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            Effort <span className="text-ink-faint">{effort}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={4}>
            <DropdownMenuRadioGroup
              value={effort}
              onValueChange={(level) => onEffortChange(level as ThinkingLevel)}
            >
              {THINKING_LEVELS.map((level) => (
                <DropdownMenuRadioItem key={level} value={level} data-effort={level}>
                  {capitalize(level)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onEffortChange(defaultEffort)}>
              Reset to {defaultEffort}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
