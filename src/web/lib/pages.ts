export type Page = "projects" | "board" | "insights" | "integrations" | "profile" | "settings";

export const PAGES: readonly Page[] = [
  "projects",
  "board",
  "insights",
  "integrations",
  "profile",
  "settings",
];

export function isPage(value: string): value is Page {
  return (PAGES as readonly string[]).includes(value);
}
