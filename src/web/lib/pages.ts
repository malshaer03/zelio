export type Page =
  | "home"
  | "inbox"
  | "more"
  | "board"
  | "projects"
  | "workflows"
  | "insights"
  | "integrations"
  | "agents"
  | "providers"
  | "profile"
  | "settings";

export const PAGES: readonly Page[] = [
  "home",
  "inbox",
  "more",
  "board",
  "projects",
  "workflows",
  "insights",
  "integrations",
  "agents",
  "providers",
  "profile",
  "settings",
];

export function isPage(value: string): value is Page {
  return (PAGES as readonly string[]).includes(value);
}
