export type Page =
  | "home"
  | "inbox"
  | "more"
  | "board"
  | "chat"
  | "projects"
  | "workflows"
  | "insights"
  | "integrations"
  | "skills"
  | "profile"
  | "settings";

export const PAGES: readonly Page[] = [
  "home",
  "inbox",
  "more",
  "board",
  "chat",
  "projects",
  "workflows",
  "insights",
  "integrations",
  "skills",
  "profile",
  "settings",
];

export function isPage(value: string): value is Page {
  return (PAGES as readonly string[]).includes(value);
}
