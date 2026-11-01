import { useEffect, useMemo, useState } from "react";
import { ChevronsLeft } from "lucide-react";
import type { ChatMessage, DraftCard, Plan } from "../orchestrator/types.js";

import { createApi, readToken, type RepoStatus } from "./lib/api";
import { useBoard } from "./lib/use-board";
import { usePanelOpen } from "./lib/use-panel-open";
import { useTheme } from "./lib/use-theme";
import { Column } from "./components/column";
import { COLUMNS } from "./components/columns";
import { PlanPanel } from "./components/plan-panel";
import { TicketTimeline } from "./components/ticket-timeline";
import { TokenGate } from "./components/token-gate";
import { TopBar } from "./components/top-bar";

export function App() {
  const [token, setToken] = useState(readToken);
  // Before the token gate: the gate is a surface too, and it should already be
  // dark for someone who chose dark.
  const { theme, toggleTheme } = useTheme();
  const {
    tickets,
    error,
    connected,
    unauthorized,
    turnStatus,
    runStatuses,
    comments,
    loadComments,
  } = useBoard(token);

  const api = useMemo(() => createApi(token), [token]);
  const [panelOpen, setPanelOpen] = usePanelOpen();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [repo, setRepo] = useState<RepoStatus | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);

  // The conversation lives on the server, so a reload (or a closed lid) comes
  // back to the same transcript and the same draft plan.
  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .conversation()
      .then((conversation) => {
        if (!live) return;
        setMessages(conversation.messages);
        setPlan(conversation.plan);
      })
      .catch(() => {
        // An empty panel is a fine fallback; sending will surface the real error.
      });
    return () => {
      live = false;
    };
  }, [api, token]);

  // The repo map is built at startup, and rebuilt when a turn finds the commit
  // moved. Poll while either is possible: a rebuild during a message is exactly
  // when the strip has something to say, and a stale "ready" would hide it.
  useEffect(() => {
    if (!token) return;
    let live = true;
    let timer: number | undefined;

    const tick = async () => {
      try {
        const status = await api.repo();
        if (!live) return;
        setRepo(status);
        if (status.indexing || planning) {
          timer = window.setTimeout(() => void tick(), status.indexing ? 700 : 1500);
        }
      } catch {
        // The strip simply stays empty; sending surfaces the real error.
      }
    };

    void tick();
    return () => {
      live = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [api, token, planning]);

  const send = async (text: string) => {
    // Optimistic: the message appears before the round-trip. The server keeps
    // it too, so a failed run leaves an honest record of what was asked.
    setMessages((current) => [...current, { role: "user", content: text, kind: "message" }]);
    setPlanning(true);
    setPlanError(null);
    try {
      const conversation = await api.send(text);
      setMessages(conversation.messages);
      setPlan(conversation.plan);
      // The run may have rebuilt the map (a new commit), and it has just left
      // the "indexing" state either way.
      void api
        .repo()
        .then(setRepo)
        .catch(() => undefined);
    } catch (cause) {
      setPlanError(cause instanceof Error ? cause.message : "the orchestrator failed");
    } finally {
      setPlanning(false);
    }
  };

  const reset = async () => {
    setMessages([]);
    setPlan(null);
    setPlanError(null);
    try {
      const conversation = await api.newChat();
      setMessages(conversation.messages);
      setPlan(conversation.plan);
    } catch (cause) {
      setPlanError(cause instanceof Error ? cause.message : "could not start a new chat");
    }
  };

  const savePlan = async (cards: DraftCard[]) => {
    const conversation = await api.savePlan(cards);
    setPlan(conversation.plan);
  };

  const confirm = async (items: { card: DraftCard; checked: boolean }[]) => {
    // Ticked cards go straight to Todo; unticked ones are kept as drafts,
    // because "not yet" is not "no".
    for (const item of items) {
      // Sequential on purpose: creation order is the order the cards appear,
      // and each confirm is a separate write to the same database.
      // oxlint-disable-next-line no-await-in-loop
      const ticket = await api.createTicket(item.card);
      // oxlint-disable-next-line no-await-in-loop
      if (item.checked) await api.confirmTicket(ticket.id);
    }

    const created = items.filter((item) => item.checked).length;
    const conversation = await api.planConfirmed({ created, kept: items.length - created });
    setMessages(conversation.messages);
    setPlan(conversation.plan);
  };

  const selectedTicket = tickets.find((ticket) => ticket.id === selectedTicketId) ?? null;

  const openTicket = (ticketId: string) => {
    setSelectedTicketId(ticketId);
    void loadComments(ticketId).catch(() => undefined);
  };

  const byColumn = useMemo(() => {
    return COLUMNS.map((column) => ({
      column,
      tickets: tickets.filter((ticket) => column.states.includes(ticket.state)),
    }));
  }, [tickets]);

  if (!token || unauthorized) {
    return <TokenGate expired={unauthorized} onToken={setToken} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar
        connected={connected}
        repo="zelio"
        total={tickets.length}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      {error && (
        <div className="border-b border-danger-line bg-danger-surface px-4 py-2 text-[13px] text-danger-ink">
          {error} — is the `zelio` process still running?
        </div>
      )}

      {/*
       * The orchestrator is a sibling of the board, not an overlay: opening it
       * narrows the columns and lets them scroll sideways, so nothing is ever
       * hidden behind the panel while you are reading a ticket.
       */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto p-3">
          {byColumn.map(({ column, tickets: columnTickets }) => (
            <Column
              key={column.id}
              column={column}
              tickets={columnTickets}
              runStatuses={runStatuses}
              comments={comments}
              onSelect={openTicket}
            />
          ))}
        </main>

        {panelOpen ? (
          <PlanPanel
            messages={messages}
            plan={plan}
            busy={planning || turnStatus !== null}
            error={planError}
            repo={repo}
            status={turnStatus}
            onSend={send}
            onConfirm={confirm}
            onSavePlan={savePlan}
            onReset={reset}
            onMinimize={() => setPanelOpen(false)}
          />
        ) : (
          // Folded away, not gone. The rail is the way back, so hiding the
          // panel never costs a trip to the top bar.
          <button
            type="button"
            onClick={() => setPanelOpen(true)}
            className="flex w-9 shrink-0 flex-col items-center gap-2.5 border-l border-line bg-surface py-3 text-ink-faint hover:bg-subtle hover:text-ink"
            aria-label="Open orchestrator"
            aria-expanded={false}
            title="Open orchestrator"
          >
            <ChevronsLeft className="size-4" />
            <span className="rotate-180 text-[11.5px] font-medium tracking-wide [writing-mode:vertical-rl]">
              Orchestrator
            </span>
          </button>
        )}
      </div>

      {selectedTicket && (
        <TicketTimeline
          ticket={selectedTicket}
          comments={comments[selectedTicket.id] ?? []}
          onClose={() => setSelectedTicketId(null)}
        />
      )}
    </div>
  );
}
