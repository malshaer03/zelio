/**
 * Skills are standing know-how a person writes once and the planner hands to a
 * card: "how we build frontend here", a terse-reply style. The harnesses' own
 * skill loading stays off (`--no-skills`, Codex's skills config), so a chosen
 * skill reaches the developer as prompt text and nowhere else.
 */
export interface Skill {
  id: string;
  name: string;
  /** One line for the planner; absent, one is taken from the text. */
  description?: string;
  /** The whole skill as the developer reads it. */
  text: string;
  enabled: boolean;
}

/**
 * A skill as the store keeps it. The Skills page keys a skill by its name and
 * has no separate id, so the name stands in for one when `id` is absent.
 */
export interface StoredSkill {
  id?: string;
  name: string;
  description?: string;
  text: string;
  enabled: boolean;
}

/**
 * Where skills live. The Skills page owns the store; the board only reads it
 * when a planner turn or a developer run starts, so an edit or a toggle there
 * takes effect on the next one.
 */
export interface SkillStore {
  listSkills(): readonly StoredSkill[];
}

/** A skill as a card carries it: the id is what is stored, the name is what is shown. */
export interface CardSkill {
  id: string;
  name: string;
}

/** A skill as the planner is told about it: enough to choose, never the text. */
export interface SkillBrief {
  id: string;
  name: string;
  description: string;
}

/** A card names a handful of skills at most; more is the planner listing everything. */
export const MAX_CARD_SKILLS = 5;
const MAX_DESCRIPTION_CHARS = 200;

/**
 * The store behind a source, when it has one. The board's database is the
 * store once it can list skills; until then every read is an empty list.
 */
export function skillStoreOf(source: unknown): SkillStore | null {
  return source !== null &&
    typeof source === "object" &&
    typeof (source as Partial<SkillStore>).listSkills === "function"
    ? (source as SkillStore)
    : null;
}

/**
 * Every skill the store has, or none when it cannot be read. A broken store
 * costs the run its skills, never the run itself.
 */
export function readSkills(store: SkillStore | null | undefined): Skill[] {
  if (!store) return [];
  try {
    const skills: unknown = store.listSkills();
    return Array.isArray(skills) ? skills.flatMap(asSkill) : [];
  } catch {
    return [];
  }
}

/**
 * One stored row as a skill, keyed by its id or else its name. A row with
 * neither is dropped; one with no text or no `enabled: true` reads as off.
 */
function asSkill(value: unknown): Skill[] {
  if (!value || typeof value !== "object") return [];
  const row = value as Partial<Record<keyof StoredSkill, unknown>>;
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const id = (typeof row.id === "string" ? row.id.trim() : "") || name;
  if (!id) return [];
  const description = typeof row.description === "string" ? row.description : "";
  return [
    {
      id,
      name: name || id,
      ...(description ? { description } : {}),
      text: typeof row.text === "string" ? row.text : "",
      enabled: row.enabled === true,
    },
  ];
}

/**
 * One line the planner can choose by: the skill's own description, else the
 * `description:` of a SKILL.md front matter, else the first line of prose.
 */
export function describeSkill(skill: Skill): string {
  const own = skill.description?.trim();
  const text = skill.text ?? "";
  const front = /^---\s*\n([\s\S]*?)\n---/.exec(text)?.[1];
  const fromFront = front
    ?.split("\n")
    .map((line) => /^description:\s*(.+)$/.exec(line.trim())?.[1])
    .find(Boolean)
    ?.replace(/^["']|["']$/g, "");
  const body = front ? text.slice(text.indexOf("---", 3) + 3) : text;
  const firstLine = body
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  const line = (own || fromFront || firstLine || "").replace(/\s+/g, " ").trim();
  return line.length > MAX_DESCRIPTION_CHARS
    ? `${line.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
    : line;
}

/** What the planner may choose from: enabled skills that have text to give. */
export function skillBriefs(skills: Skill[]): SkillBrief[] {
  return skills
    .filter((skill) => skill.enabled && skill.text.trim())
    .map((skill) => ({ id: skill.id, name: skill.name, description: describeSkill(skill) }));
}

/**
 * The skills a ticket's run reads, in the order the card chose them. One that
 * was disabled, deleted or emptied since is left out: the run starts without
 * it rather than failing over it.
 */
export function chosenSkills(ids: readonly string[] | null | undefined, skills: Skill[]): Skill[] {
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const seen = new Set<string>();
  const chosen: Skill[] = [];
  for (const id of ids ?? []) {
    const skill = byId.get(id);
    if (!skill || seen.has(id) || !skill.enabled || !skill.text.trim()) continue;
    seen.add(id);
    chosen.push(skill);
  }
  return chosen;
}

/**
 * A card's skill list as written by the planner or edited in the dialog: ids,
 * or `{ id, name }` pairs. Anything else is dropped, duplicates collapse, and
 * the list is capped.
 */
export function normaliseCardSkills(value: unknown): CardSkill[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const skills: CardSkill[] = [];
  for (const entry of value) {
    const id =
      typeof entry === "string"
        ? entry.trim()
        : entry && typeof entry === "object" && typeof (entry as CardSkill).id === "string"
          ? (entry as CardSkill).id.trim()
          : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name =
      entry && typeof entry === "object" && typeof (entry as CardSkill).name === "string"
        ? (entry as CardSkill).name.trim()
        : "";
    skills.push({ id, name: name || id });
    if (skills.length === MAX_CARD_SKILLS) break;
  }
  return skills;
}

/** The ids a ticket stores, from whatever shape the card sent. */
export function skillIds(value: unknown): string[] {
  return normaliseCardSkills(value).map((skill) => skill.id);
}

/**
 * The chosen skills as a section of the developer's system prompt. Each is
 * pasted whole: the person wrote it for this, and the harness will not load it.
 */
export function renderSkillsSection(skills: Skill[]): string {
  if (skills.length === 0) return "";
  return [
    "## Skills chosen for this ticket",
    "",
    "The planner chose these skills for this ticket. Apply them where they fit the work. Where one disagrees with the repository file or the board rules, those win.",
    ...skills.flatMap((skill) => ["", `### ${skill.name}`, "", skill.text.trim()]),
  ].join("\n");
}
