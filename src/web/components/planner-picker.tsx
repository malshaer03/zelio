import { ChevronDown } from "lucide-react";

import { HarnessIcon } from "./harness-icon";
import { modelLabel } from "./model-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** The chip's model when nothing says which one the harness will pick. */
export const HARNESS_CHOICE = "Harness choice";

/**
 * One chip for what the planner runs on: harness and model. Effort is its own
 * control (`ThinkingSlider`), because it changes far more often than these two.
 *
 * The menu holds one submenu for each. The empty
 * model row is "no override": it sends no model, so a later change to the board,
 * profile or harness default is followed. It is labelled with what that resolves
 * to now, and a listed model it resolves to is not listed again. A value the
 * harness no longer lists stays as its own row so the chip never claims a model
 * nobody chose.
 *
 * Edit agents passes three extras New task does not need: `harnessDefault`
 * adds an empty harness row that follows the machine default, and
 * `onCustomHarness` / `onCustomModel` add an item that asks the parent to show
 * a free-text field for a command or model id nobody lists.
 */
export function PlannerPicker({
  harness,
  harnesses,
  onHarnessChange,
  model,
  models,
  onModelChange,
  disabled = false,
  subject = "Planner",
  defaultModelLabel,
  harnessDefault,
  onCustomHarness,
  onCustomModel,
  ghost = false,
}: {
  harness: string;
  harnesses: readonly { id: string; label: string }[];
  onHarnessChange: (harness: string) => void;
  /** The chosen model id; empty means the harness default. */
  model: string;
  /** Undefined while discovery is pending; an empty list means it finished without models. */
  models: readonly string[] | undefined;
  onModelChange: (model: string) => void;
  disabled?: boolean;
  subject?: string;
  defaultModelLabel?: string;
  /** The machine default; set, an empty `harness` means "follow it". */
  harnessDefault?: string;
  onCustomHarness?: () => void;
  onCustomModel?: () => void;
  /** Borderless chip for composers (pi-gui shape); the box around it is the surface. */
  ghost?: boolean;
}) {
  const nameOf = (id: string) => harnesses.find((item) => item.id === id)?.label ?? id;
  const runs = harness || harnessDefault || "";
  const harnessName = nameOf(runs);
  const savedCustom = harness && !harnesses.some((item) => item.id === harness) ? harness : "";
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
        aria-label={`${subject}: ${harnessName}, ${shown ? `${shown} model` : "harness's choice of model"}`}
        title={shown || "Model chosen by the harness"}
        data-harness={runs}
        data-model={model}
        className={
          ghost
            ? "flex max-w-[16rem] shrink-0 items-center gap-1.5 rounded-md border border-transparent px-1.5 py-1 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
            : "flex max-w-[16rem] shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
        }
      >
        <HarnessIcon harness={runs} className="size-3.5 shrink-0" />
        <span className="truncate">{harnessName}</span>
        <span className="truncate text-ink-faint">{`· ${modelName}`}</span>
        <ChevronDown className="size-3.5 shrink-0 text-ink-faint" strokeWidth={2} />
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-60">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            Harness <span className="truncate text-ink-faint">{harnessName}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={4}>
            <DropdownMenuRadioGroup value={harness} onValueChange={onHarnessChange}>
              {harnessDefault !== undefined && (
                <DropdownMenuRadioItem value="" data-harness="" title="Follows the machine default">
                  {nameOf(harnessDefault)} <span className="text-ink-faint">· machine default</span>
                </DropdownMenuRadioItem>
              )}
              {harnesses.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id} data-harness={item.id}>
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
              {savedCustom && (
                <DropdownMenuRadioItem value={savedCustom} data-harness={savedCustom}>
                  <span className="truncate font-mono">{savedCustom}</span>
                </DropdownMenuRadioItem>
              )}
            </DropdownMenuRadioGroup>
            {onCustomHarness && (
              <DropdownMenuItem onClick={onCustomHarness}>Custom command…</DropdownMenuItem>
            )}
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
            {onCustomModel && (
              <DropdownMenuItem onClick={onCustomModel}>Custom model id…</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
