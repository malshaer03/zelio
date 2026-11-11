import { Asterisk, FileCode2, Pi, Terminal, type LucideIcon } from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  pi: Pi,
  codex: Terminal,
  claude: Asterisk,
};

/** One icon per known harness; any other name gets the generic code icon. */
export function HarnessIcon({ harness, className }: { harness: string; className?: string }) {
  const Icon = ICONS[harness.trim().toLowerCase()] ?? FileCode2;
  return <Icon className={className ?? "size-3.5 shrink-0"} aria-hidden="true" />;
}
