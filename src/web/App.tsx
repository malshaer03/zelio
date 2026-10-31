import { useMemo, useState } from "react";
import type { ChatMessage, DraftCard, Plan } from "../orchestrator/types.js";

import { createApi, readToken } from "./lib/api";
import { useBoard } from "./lib/use-board";
import { Column } from "./components/column";
import { COLUMNS } from "./components/columns";
import { PlanPanel } from "./components/plan-panel";
import { TokenGate } from "./components/token-gate";
import { TopBar } from "./components/top-bar";

export function App() {
  const [token, setToken] = useState(readToken);
  const { tickets, error, connected, unauthorized } = useBoard(token);

  const api = useMemo(() => createApi(token), [token]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const send = async (text: string) => {
    const next: ChatMessage[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setPlanning(true);
    setPlanError(null);
    try {
      const result = await api.plan(next);
      setPlan(result);
      const said = [result.reply, ...result.questions].filter(Boolean).join("\n\n");
      if (said) setMessages([...next, { role: "assistant", content: said }]);
    } catch (cause) {
      setPlanError(cause instanceof Error ? cause.message : "the orchestrator failed");
    } finally {
      setPlanning(false);
    }
  };

  const reset = () => {
    setMessages([]);
    setPlan(null);
    setPlanError(null);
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
    setPlan(null);
    setMessages([]);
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
        planOpen={panelOpen}
        onPlan={() => setPanelOpen((open) => !open)}
      />

      {error && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-[13px] text-red-800">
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
            <Column key={column.id} column={column} tickets={columnTickets} />
          ))}
        </main>

        {panelOpen && (
          <PlanPanel
            messages={messages}
            plan={plan}
            busy={planning}
            error={planError}
            onSend={send}
            onConfirm={confirm}
            onReset={reset}
            onClose={() => setPanelOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
