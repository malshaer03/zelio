import { createContext, useContext, type ReactNode } from "react";

/**
 * What the whole surface needs to know about its connection and its authority.
 * The banner reads it, and a write control asks `canWrite` before it offers
 * something the Mac would refuse anyway. The server remains the authority.
 */
export interface BoardModeValue {
  offline: boolean;
  lastSeen: string | null;
  lastUpdated: string | null;
  versionMismatch: boolean;
  canWrite: boolean;
  remote: boolean;
}

const DEFAULT: BoardModeValue = {
  offline: false,
  lastSeen: null,
  lastUpdated: null,
  versionMismatch: false,
  canWrite: true,
  remote: false,
};

const BoardModeContext = createContext<BoardModeValue>(DEFAULT);

export function BoardModeProvider({
  value,
  children,
}: {
  value: BoardModeValue;
  children: ReactNode;
}) {
  return <BoardModeContext.Provider value={value}>{children}</BoardModeContext.Provider>;
}

export function useBoardMode(): BoardModeValue {
  return useContext(BoardModeContext);
}
