import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export interface Project {
  id: string;
  name: string;
  repositories: { name: string; root: string }[];
  createdAt: string;
  updatedAt: string;
}

export function projectsFile(): string {
  return join(process.env.ZELIO_HOME?.trim() || join(homedir(), ".zelio"), "projects.json");
}

function canonical(root: string): string {
  return realpathSync(resolve(root));
}

export function listProjects(file = projectsFile()): Project[] {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { projects?: unknown };
    return Array.isArray(data.projects) ? (data.projects as Project[]) : [];
  } catch {
    return [];
  }
}

export function saveProject(
  input: { id?: string; name: string; repositories: string[] },
  file = projectsFile(),
): Project {
  const name = input.name.trim();
  if (!name) throw new Error("Project name is required.");
  if (!Array.isArray(input.repositories) || input.repositories.length < 1) {
    throw new Error("Select at least one repository folder.");
  }
  const repositories = [
    ...new Set(
      input.repositories.map((path) => {
        if (typeof path !== "string" || !path.trim())
          throw new Error("A repository folder path is required.");
        let root: string;
        try {
          root = canonical(path);
        } catch {
          throw new Error(`Folder does not exist: ${path}`);
        }
        if (!statSync(root).isDirectory()) throw new Error(`Not a folder: ${path}`);
        if (!existsSync(join(root, ".git"))) throw new Error(`Not a Git repository: ${root}`);
        return root;
      }),
    ),
  ].map((root) => ({ root, name: basename(root) }));
  const all = listProjects(file);
  const existing = input.id ? all.find((project) => project.id === input.id) : undefined;
  const now = new Date().toISOString();
  const project: Project = {
    id: existing?.id ?? `P-${crypto.randomUUID()}`,
    name,
    repositories,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const next = existing
    ? all.map((item) => (item.id === project.id ? project : item))
    : [...all, project];
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ projects: next }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  return project;
}
