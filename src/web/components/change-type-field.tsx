import { CHANGE_TYPES, type ChangeType } from "../../run/change-type.js";

/**
 * The card's kind, as a choice rather than a sentence the planner infers. It is
 * the prefix of the branch the ticket will run on, so the person reviewing a
 * draft is the last chance to say "this is a fix, not a feature" before a branch
 * named `feat/` exists on disk.
 */
export function ChangeTypeField({
  value,
  onChange,
  label = "Type",
}: {
  value: ChangeType;
  onChange: (type: ChangeType) => void;
  label?: string;
}) {
  return (
    <label className="flex items-center gap-2 px-1">
      <span className="text-[10.5px] font-medium uppercase tracking-wide text-ink-faint">
        {label}
      </span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as ChangeType)}
        aria-label={label}
        className="rounded border border-line bg-surface px-1 py-0.5 font-mono text-[12px] text-ink outline-none hover:border-line-strong focus:border-ink-faint"
      >
        {CHANGE_TYPES.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </select>
    </label>
  );
}
