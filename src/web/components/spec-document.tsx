import { useState } from "react";

import type { DraftCard } from "../../orchestrator/types.js";
import { cn } from "../lib/utils";

/**
 * A ready spec is a document, not a form.
 *
 * The planner has already written the page: a title, a goal, then what it ruled
 * out, what done means and which files it expects to touch. Showing that as five
 * bordered inputs with uppercase labels asks the person to proofread a form they
 * never wanted to fill in, and buries the shape of the work in the chrome of the
 * fields. So the card is drawn the way it reads: a heading, a paragraph, a rule,
 * and headed sections under it.
 *
 * Editing is still one click away, and it is per block: clicking the goal turns
 * the goal into a field and leaves the acceptance criteria as sentences. A sheet
 * where any click makes everything a field again is the form with extra steps.
 */

type Block = "title" | "goal" | "context" | "out_of_scope" | "acceptance" | "likely_files";

/** The headed sections under the rule, in the order a spec is read. */
const SECTIONS: { block: Block; label: string; empty: string }[] = [
  { block: "context", label: "Context", empty: "No facts recorded yet" },
  { block: "out_of_scope", label: "Out of scope", empty: "Nothing ruled out yet" },
  { block: "acceptance", label: "Acceptance", empty: "Nothing to check yet" },
  { block: "likely_files", label: "Likely files", empty: "No files named yet" },
];

export function SpecDocument({
  card,
  onChange,
}: {
  card: DraftCard;
  /** A patch on the card, the same one a form field would have sent. */
  onChange: (patch: Partial<DraftCard>) => void;
}) {
  const [editing, setEditing] = useState<Block | null>(null);

  // The card is the source of truth: what is typed here is what the ticket gets,
  // not a draft of a draft.
  const read = (block: Block): string =>
    block === "likely_files"
      ? card.likely_files.join(", ")
      : block === "context"
        ? (card.context ?? []).join("\n")
        : card[block];

  const write = (block: Block, value: string) => {
    switch (block) {
      case "title":
        onChange({ title: value });
        return;
      case "goal":
        onChange({ goal: value });
        return;
      case "out_of_scope":
        onChange({ out_of_scope: value });
        return;
      case "acceptance":
        onChange({ acceptance: value });
        return;
      case "context":
        onChange({
          context: value
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
        });
        return;
      case "likely_files":
        // One line on the page, a list on the card: the comma is the person's
        // editor, not a syntax they have to learn.
        onChange({
          likely_files: value
            .split(",")
            .map((file) => file.trim())
            .filter(Boolean),
        });
    }
  };

  const done = () => setEditing(null);

  return (
    <div className="space-y-3">
      <SpecBlock
        as="h3"
        block="title"
        label="title"
        value={card.title}
        empty="Untitled card"
        editing={editing}
        onEdit={setEditing}
        onChange={write}
        onDone={done}
        className="text-[19px] font-bold leading-tight tracking-[-0.01em] text-ink"
      />

      <SpecBlock
        block="goal"
        label="goal"
        value={card.goal}
        empty="No goal yet"
        multiline
        editing={editing}
        onEdit={setEditing}
        onChange={write}
        onDone={done}
        className="text-[13.5px] leading-relaxed text-ink-soft"
      />

      <hr className="border-t-[3px] border-line" />

      {SECTIONS.map((section) => (
        <section key={section.block} className="space-y-1">
          <h4 className="text-[12.5px] font-semibold text-ink">{section.label}</h4>
          <SpecBlock
            block={section.block}
            label={section.label.toLowerCase()}
            value={read(section.block)}
            empty={section.empty}
            multiline={section.block !== "likely_files"}
            editing={editing}
            onEdit={setEditing}
            onChange={write}
            onDone={done}
            className="text-[13px] leading-relaxed text-ink-soft"
          />
        </section>
      ))}
    </div>
  );
}

/**
 * One block of the page: its words at rest, a field only while it is the block
 * being edited. `as` is the element the words sit in, so the title is still a
 * heading to a screen reader while a click makes it editable.
 */
function SpecBlock({
  block,
  label,
  value,
  empty,
  editing,
  onEdit,
  onChange,
  onDone,
  multiline,
  className,
  as: Tag = "div",
}: {
  block: Block;
  /** What the block is called when it is a field, never printed at rest. */
  label: string;
  value: string;
  /** What the page says when the planner left this block blank. */
  empty: string;
  editing: Block | null;
  onEdit: (block: Block) => void;
  onChange: (block: Block, value: string) => void;
  onDone: () => void;
  multiline?: boolean;
  /** The block's typography at rest: a heading is not a paragraph. */
  className?: string;
  as?: "div" | "h3";
}) {
  const field = cn(
    "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5",
    "leading-relaxed text-ink outline-none transition-colors focus:border-ink-faint",
    className,
  );

  if (editing === block) {
    const shared = {
      autoFocus: true,
      "aria-label": label,
      value,
      onChange: (event: { target: { value: string } }) => onChange(block, event.target.value),
      onBlur: onDone,
      onKeyDown: (event: { key: string }) => {
        // A block is a paragraph, not a commit: Escape puts the page back
        // without typing anything, Enter stays a newline inside the text.
        if (event.key === "Escape") onDone();
      },
    };

    return multiline ? (
      <textarea
        {...shared}
        rows={Math.min(6, Math.max(2, Math.ceil(value.length / 60) + 1))}
        className={cn(field, "resize-y")}
      />
    ) : (
      <input {...shared} className={field} />
    );
  }

  return (
    <Tag className={className}>
      <span
        role="button"
        tabIndex={0}
        data-spec-block={block}
        aria-label={`Edit ${label}`}
        onClick={() => onEdit(block)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onEdit(block);
        }}
        className="-mx-1 block cursor-text whitespace-pre-line rounded-md px-1 outline-none transition-colors hover:bg-picked focus-visible:ring-1 focus-visible:ring-line-strong"
      >
        {value.trim() ? value : <span className="text-ink-faint">{empty}</span>}
      </span>
    </Tag>
  );
}
