import { useCallback, useEffect, useState } from "react";
import type { ProviderId, ProviderMethod, ProviderStatus } from "../lib/api";
import { Button } from "./ui/button";

export interface ProvidersApi {
  providers(): Promise<ProviderStatus[]>;
  providerLogin(id: ProviderId, method: ProviderMethod): Promise<unknown>;
}

export function ProvidersPage({ api, onLogin }: { api: ProvidersApi; onLogin(): void }) {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setProviders(await api.providers());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read provider status. Retry.");
    }
  }, [api]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = async (id: ProviderId, method: ProviderMethod) => {
    setBusy(`${id}-${method}`);
    setError(null);
    try {
      await api.providerLogin(id, method);
      onLogin();
      await refresh();
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : "Native login could not start"}. Retry when ready.`,
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="min-h-0 flex-1 overflow-auto p-6">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Providers</h1>
          <p className="mt-1 text-sm text-ink-faint">Native authentication stays with each tool.</p>
        </div>
        <Button variant="secondary" onClick={() => void refresh()}>
          Refresh status
        </Button>
      </header>
      {error && (
        <p role="alert" className="mb-4 rounded-lg bg-danger-soft p-3 text-sm text-danger-ink">
          {error}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {(["pi", "codex", "claude"] as const).map((id) => {
          const provider = providers.find((item) => item.id === id);
          const label = provider?.label ?? { pi: "Pi", codex: "Codex", claude: "Claude Code" }[id];
          return (
            <section key={id} className="rounded-xl border border-line bg-surface p-5">
              <h2 className="text-lg font-semibold text-ink">{label}</h2>
              {!provider ? (
                <p className="mt-3 text-sm text-ink-faint">
                  Checking installation and authentication…
                </p>
              ) : (
                <>
                  <p className="mt-2 text-sm text-ink-soft">
                    {provider.installed
                      ? `Installed${provider.version ? ` · ${provider.version}` : ""}`
                      : "Not installed"}
                  </p>
                  {id === "pi" && provider.installed ? (
                    <div className="mt-3 space-y-2 text-sm">
                      <p>
                        Anthropic: {provider.providers?.anthropic ? "Connected" : "Not connected"}
                      </p>
                      <p>
                        OpenAI/Codex:{" "}
                        {provider.providers?.["openai-codex"] ? "Connected" : "Not connected"}
                      </p>
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-ink-soft">
                      {provider.authenticated
                        ? `Connected${provider.method ? ` · ${provider.method}` : ""}`
                        : "Not connected"}
                    </p>
                  )}
                  {!provider.installed ? (
                    <p className="mt-3 text-sm text-ink-faint">
                      Install this tool to use native login.
                    </p>
                  ) : id === "pi" ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button disabled={!!busy} onClick={() => void login("pi", "anthropic")}>
                        Connect Anthropic
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={!!busy}
                        onClick={() => void login("pi", "openai-codex")}
                      >
                        Connect OpenAI/Codex
                      </Button>
                    </div>
                  ) : !provider.authenticated ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button disabled={!!busy} onClick={() => void login(id, "api-key")}>
                        API key
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={!!busy}
                        onClick={() => void login(id, "account")}
                      >
                        Subscription account
                      </Button>
                    </div>
                  ) : null}
                  {provider.error && !provider.authenticated && (
                    <p className="mt-3 text-xs text-ink-faint">{provider.error}</p>
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>
    </main>
  );
}
