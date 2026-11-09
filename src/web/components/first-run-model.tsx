import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { createApi } from "../lib/api";
import { Button } from "./ui/button";

type Api = ReturnType<typeof createApi>;

export function FirstRunModelDialog({
  api,
  harness,
  onSaved,
}: {
  api: Api;
  harness: string;
  onSaved: (setup: Awaited<ReturnType<Api["setup"]>>) => void;
}) {
  const [models, setModels] = useState<string[]>([]);
  const [plannerModel, setPlannerModel] = useState("");
  const [developerModel, setDeveloperModel] = useState("");
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .agentModels(harness)
      .then((result) => {
        if (!live) return;
        setModels(result.models);
        setPlannerModel(result.models[0] ?? "");
        setDeveloperModel(result.models[0] ?? "");
        setDiscoveryError(result.error);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setDiscoveryError(cause instanceof Error ? cause.message : "Model discovery failed.");
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [api, harness]);

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      const setup = await api.saveSetup({
        plannerModel: plannerModel.trim(),
        developerModel: developerModel.trim(),
      });
      onSaved(setup);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "Could not save the model.");
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-run-model-title"
        data-first-run-model
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl"
      >
        <h2 id="first-run-model-title" className="text-lg font-semibold text-ink">
          Choose models
        </h2>
        <p className="mt-2 text-sm text-ink-soft">
          Choose a model for planning and another for developer runs, or use {harness}'s default for
          both.
        </p>
        {saveError ? (
          <p role="alert" className="mt-4 text-sm text-danger-ink">
            {saveError}
          </p>
        ) : null}
        {!loading && !discoveryError && models.length > 0 ? (
          <>
            <label className="mt-5 block text-sm text-ink-soft">
              Planner model
              <select
                aria-label="Planner model"
                className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink"
                value={plannerModel}
                onChange={(event) => setPlannerModel(event.target.value)}
              >
                <option value="">Harness default</option>
                {models.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </label>
            <label className="mt-4 block text-sm text-ink-soft">
              Developer model
              <select
                aria-label="Developer model"
                className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink"
                value={developerModel}
                onChange={(event) => setDeveloperModel(event.target.value)}
              >
                <option value="">Harness default</option>
                {models.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
        {!loading && (discoveryError || models.length === 0) ? (
          <>
            <p className="mt-4 text-sm text-danger-ink">
              {discoveryError ?? "No models were reported."} You can enter a model id or use the
              harness default.
            </p>
            <input
              aria-label="Model id"
              className="mt-3 w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink"
              value={plannerModel}
              onChange={(event) => setPlannerModel(event.target.value)}
            />
            <input
              aria-label="Developer model id"
              className="mt-3 w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink"
              value={developerModel}
              onChange={(event) => setDeveloperModel(event.target.value)}
              placeholder="Developer model id"
            />
          </>
        ) : null}
        {loading ? (
          <>
            <label className="mt-5 block text-sm text-ink-soft">
              Planner model
              <span
                aria-label="Planner model loading"
                className="mt-2 block h-[38px] animate-pulse rounded-lg border border-line bg-sunken"
              />
            </label>
            <label className="mt-4 block text-sm text-ink-soft">
              Developer model
              <span
                aria-label="Developer model loading"
                className="mt-2 block h-[38px] animate-pulse rounded-lg border border-line bg-sunken"
              />
            </label>
          </>
        ) : null}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button
            variant="primary"
            size="lg"
            disabled={saving || loading}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
