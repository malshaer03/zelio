export type Page =
  | "projects"
  | "board"
  | "workflows"
  | "insights"
  | "integrations"
  | "agents"
  | "profile"
  | "settings";

export const PAGES: readonly Page[] = [
  "projects",
  "board",
  "workflows",
  "insights",
  "integrations",
  "agents",
  "profile",
  "settings",
];

export function isPage(value: string): value is Page {
  return (PAGES as readonly string[]).includes(value);
}
