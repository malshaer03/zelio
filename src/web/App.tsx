import { useMemo, useState } from "react";

import { readToken } from "./lib/api";
import { useBoard } from "./lib/use-board";
import { Column } from "./components/column";
import { COLUMNS } from "./components/columns";
import { TokenGate } from "./components/token-gate";
import { TopBar } from "./components/top-bar";

export function App() {
  const [token, setToken] = useState(readToken);
  const { tickets, error, connected, unauthorized } = useBoard(token);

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
      <TopBar connected={connected} repo="zelio" total={tickets.length} />

      {error && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-[13px] text-red-800">
          {error} — is the `zelio` process still running?
        </div>
      )}

      <main className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3">
        {byColumn.map(({ column, tickets: columnTickets }) => (
          <Column key={column.id} column={column} tickets={columnTickets} />
        ))}
      </main>
    </div>
  );
}
