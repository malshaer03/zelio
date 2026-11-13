import { useEffect, useState } from "react";

import { createApi, type Skill } from "../lib/api";
import { cn } from "../lib/utils";
import { PageShell } from "./pages";

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

export function SkillsPage({ api }: { api: ReturnType<typeof createApi> }) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [link, setLink] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", text: "", source: "" });
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .skills()
      .then((loadedSkills) => {
        if (!live) return;
        setSkills(loadedSkills);
        setLoaded(true);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setError(messageOf(cause, "Could not load the skills"));
        setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [api]);

  const replace = (saved: Skill) =>
    setSkills((current) => current.map((skill) => (skill.name === saved.name ? saved : skill)));

  /** Reads the file into the form. Nothing is saved until the person adds it. */
  const loadLink = async () => {
    setImporting(true);
    setImportError(null);
    try {
      setDraft(await api.importSkill(link));
    } catch (cause) {
      setImportError(messageOf(cause, "Could not load that file"));
    } finally {
      setImporting(false);
    }
  };

  const addSkill = async () => {
    if (!draft.name.trim()) {
      setAddError("Give the skill a name before adding it.");
      return;
    }
    if (!draft.text.trim()) {
      setAddError("The skill needs some text before it can be added.");
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      const saved = await api.addSkill({
        name: draft.name.trim(),
        text: draft.text,
        source: draft.source,
      });
      setSkills((current) => [...current, saved]);
      setDraft({ name: "", text: "", source: "" });
      setLink("");
    } catch (cause) {
      setAddError(messageOf(cause, "Could not add the skill"));
    } finally {
      setAdding(false);
    }
  };

  return (
    <PageShell
      eyebrow="Skills"
      title="Reusable agent guidance"
      description="Keep the guidance you want agents to reuse in one place. Paste a GitHub link to a skill file to load its text, then add it. Switch a skill off to keep it without using it."
    >
      {error && (
        <p className="mb-4 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12.5px] text-danger-ink">
          {error}
        </p>
      )}

      <section className="rounded-xl border border-line bg-surface p-5">
        <h2 className="text-[13px] font-semibold text-ink">Add a skill</h2>

        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="block min-w-0 flex-1">
            <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
              GitHub file link
            </span>
            <input
              value={link}
              onChange={(event) => setLink(event.target.value)}
              placeholder="https://github.com/owner/repo/blob/main/skills/frontend/SKILL.md"
              className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-[12.5px] text-ink outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => void loadLink()}
            disabled={importing || !link.trim()}
            className="rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] font-medium text-ink-soft disabled:opacity-50"
          >
            {importing ? "Loading…" : "Load from link"}
          </button>
        </div>
        {importError && (
          <p className="mt-2 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12.5px] text-danger-ink">
            {importError}
          </p>
        )}

        <div className="mt-4 grid gap-3">
          <label className="block">
            <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
              Name
            </span>
            <input
              aria-label="Skill name"
              value={draft.name}
              onChange={(event) =>
                setDraft((current) => ({ ...current, name: event.target.value }))
              }
              className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-[12.5px] text-ink outline-none"
            />
          </label>
          <label className="block">
            <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
              Text
            </span>
            <textarea
              aria-label="Skill text"
              value={draft.text}
              onChange={(event) =>
                setDraft((current) => ({ ...current, text: event.target.value }))
              }
              rows={6}
              className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-[12px] leading-relaxed text-ink outline-none"
            />
          </label>
          {draft.source && (
            <p className="text-[11.5px] text-ink-faint">
              Loaded from{" "}
              <a href={draft.source} target="_blank" rel="noreferrer" className="underline">
                {draft.source}
              </a>
            </p>
          )}
        </div>

        {addError && (
          <p className="mt-3 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12.5px] text-danger-ink">
            {addError}
          </p>
        )}
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => void addSkill()}
            disabled={adding}
            className="rounded-lg bg-ink px-3 py-1.5 text-[12.5px] font-medium text-canvas disabled:opacity-50"
          >
            {adding ? "Adding…" : "Add skill"}
          </button>
        </div>
      </section>

      <section className="mt-6">
        <h2 className="text-[13px] font-semibold text-ink">Your skills</h2>
        {!loaded ? (
          <p className="mt-3 text-[12.5px] text-ink-faint">Loading skills…</p>
        ) : skills.length === 0 && !error ? (
          <p className="mt-3 text-[12.5px] text-ink-soft">
            No skills yet. Add one above, or paste a GitHub link to a skill file.
          </p>
        ) : (
          <div className="mt-3 grid items-start gap-4 sm:grid-cols-2">
            {skills.map((skill) => (
              <SkillCard key={skill.name} api={api} skill={skill} onSaved={replace} />
            ))}
          </div>
        )}
      </section>
    </PageShell>
  );
}

function SkillCard({
  api,
  skill,
  onSaved,
}: {
  api: ReturnType<typeof createApi>;
  skill: Skill;
  onSaved: (saved: Skill) => void;
}) {
  const [text, setText] = useState(skill.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = text !== skill.text;

  const save = async () => {
    if (!text.trim()) {
      setError("A skill needs some text.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await api.updateSkill(skill.name, { text }));
    } catch (cause) {
      setError(messageOf(cause, `Could not save ${skill.name}`));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async () => {
    setError(null);
    try {
      onSaved(await api.updateSkill(skill.name, { enabled: !skill.enabled }));
    } catch (cause) {
      setError(messageOf(cause, `Could not switch ${skill.name}`));
    }
  };

  return (
    <article className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[13.5px] font-semibold text-ink">{skill.name}</h3>
          {skill.source && (
            <a
              href={skill.source}
              target="_blank"
              rel="noreferrer"
              className="mt-0.5 block truncate text-[11.5px] text-ink-faint underline"
            >
              {skill.source}
            </a>
          )}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={skill.enabled}
          aria-label={`${skill.name} enabled`}
          onClick={() => void toggle()}
          className={cn(
            "relative h-6 w-10 shrink-0 rounded-full transition-colors",
            skill.enabled ? "bg-ink" : "bg-line-strong",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
              skill.enabled && "translate-x-4",
            )}
          />
        </button>
      </div>

      <textarea
        aria-label={`${skill.name} text`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={6}
        className="mt-3 w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-[12px] leading-relaxed text-ink outline-none"
      />

      {error && (
        <p className="mt-2 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12.5px] text-danger-ink">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || saving}
          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink-soft disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save text"}
        </button>
      </div>
    </article>
  );
}
