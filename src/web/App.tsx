import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronsLeft } from "lucide-react";
import type { ChatMessage, DraftCard, Plan, PlanAnswer } from "../orchestrator/types.js";
import { inDependencyOrder, withTicketIds } from "../run/dependencies.js";
import type { ThinkingLevel } from "../run/thinking.js";
import {
  emptyWorkflow,
  hasWorkflow,
  type StageWorkflow,
  type WorkflowStage,
} from "../run/workflow.js";

import {
  createApi,
  readToken,
  type AgentProfile,
  type BoardSettings,
  type DiffSummary,
  type ProfilePatch,
  type RepoEntry,
  type RepoStatus,
  type SetupConfig,
  type State,
  type ThreadSummary,
} from "./lib/api";
import { isTextEntry } from "./lib/capture";
import { cardsForColumn } from "./lib/move-motion";
import { BoardModeProvider } from "./lib/board-mode";
import { useBoard } from "./lib/use-board";
import { useNotifications } from "./lib/use-notifications";
import { usePage, useTicketRoute } from "./lib/use-page";
import { usePanelOpen } from "./lib/use-panel-open";
import type { Dictation } from "./lib/voice";
import { Column } from "./components/column";
import { COLUMNS } from "./components/columns";
import { MobileNav } from "./components/mobile-nav";
import { MobileHome, MobileMore } from "./components/mobile-pages";
import { AlertPrompt } from "./components/alert-prompt";
import { NotificationBell } from "./components/notification-bell";
import { MobileTickets } from "./components/mobile-tickets";
import { NewTaskDialog, type RunDefaults, type TaskTurn } from "./components/new-task";
import { OfflineBanner } from "./components/offline-banner";
import { PairGate } from "./components/pair-gate";
import { PairPhoneDialog } from "./components/pair-phone";
import {
  AgentEditor,
  IntegrationsPage,
  InsightsPage,
  ProfilePage,
  ProjectsPage,
  SettingsPage,
  WorkflowsPage,
} from "./components/pages";
import { ChatPage, type ChatProjectOption } from "./components/chat-page";
import { PlanPanel } from "./components/plan-panel";
import { SkillsPage } from "./components/skills-page";
import { SearchPalette } from "./components/search-palette";
import { TerminalPanel, useTerminalShortcut } from "./components/terminal-panel";
import { Sidebar } from "./components/sidebar";
import { TicketDrawer } from "./components/ticket-panel";
import { TokenGate } from "./components/token-gate";
import { TopBar } from "./components/top-bar";
import {
  ALL_REPOS,
  RepoScopeContext,
  readRepoFilter,
  saveRepoFilter,
  ticketRepoName,
  type RepoScope,
} from "./lib/repos";
import { WorkflowEditor } from "./components/workflow-editor";

/**
 * Temporarily off while the board design is being tested. The panel and its
 * folded rail are both gone from the layout; flip this back on to restore them.
 */
const SHOW_ORCHESTRATOR = false;

export function App() {
  const [token, setToken] = useState(readToken);
  const {
    tickets,
    archived,
    moves,
    error,
    connected,
    live: liveUpdates,
    unauthorized,
    revoked,
    remote,
    sessionChecked,
    capabilities,
    account,
    versionMismatch,
    offline,
    lastUpdated,
    tick: boardTick,
    turnStatus,
    runStatuses,
    comments,
    runRecords,
    runCosts,
    loadComments,
    addComment,
    createTicket,
  } = useBoard(token);

  const canWrite = !offline && (!remote || capabilities.includes("board:write"));

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);

  const openTicket = useCallback(
    (ticketId: string) => {
      setSelectedTicketId(ticketId);
      void loadComments(ticketId).catch(() => undefined);
    },
    [loadComments],
  );

  // A `#/ticket/<id>` link opens that ticket once the board knows it. The ref
  // means the link opens its panel once; closing the panel leaves the hash alone
  // and must not reopen it on the next tick.
  const routedTicketId = useTicketRoute();
  const openedRoute = useRef<string | null>(null);
  useEffect(() => {
    if (!routedTicketId) {
      openedRoute.current = null;
      return;
    }
    if (openedRoute.current === routedTicketId) return;
    if (![...tickets, ...archived].some((ticket) => ticket.id === routedTicketId)) return;
    openedRoute.current = routedTicketId;
    openTicket(routedTicketId);
  }, [routedTicketId, tickets, archived, openTicket]);

  // A tile that is open follows the board's ticks: comments and the latest run
  // are per-ticket reads, so the snapshot only says "ask again".
  useEffect(() => {
    if (!selectedTicketId) return;
    void loadComments(selectedTicketId).catch(() => undefined);
  }, [boardTick, selectedTicketId, loadComments]);

  const api = useMemo(() => createApi(token), [token]);
  const [cliVersion, setCliVersion] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .version()
      .then((info) => {
        if (!cancelled && info.cliVersion && info.cliVersion !== "unknown") {
          setCliVersion(info.cliVersion);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);
  const loadSelectedMergeOptions = useCallback(
    () =>
      selectedTicketId
        ? api.mergeOptions(selectedTicketId)
        : Promise.reject(new Error("No ticket is selected")),
    [api, selectedTicketId],
  );
  const mergeSelectedTicket = useCallback(
    (method: Parameters<typeof api.mergeTicket>[1], headSha: string) =>
      selectedTicketId
        ? api.mergeTicket(selectedTicketId, method, headSha)
        : Promise.reject(new Error("No ticket is selected")),
    [api, selectedTicketId],
  );
  const loadSelectedChecks = useCallback(
    () =>
      selectedTicketId
        ? api.pullRequestChecks(selectedTicketId)
        : Promise.reject(new Error("No ticket is selected")),
    [api, selectedTicketId],
  );
  const fixSelectedCheck = useCallback(
    (name: string) =>
      selectedTicketId
        ? api.fixCheck(selectedTicketId, name)
        : Promise.reject(new Error("No ticket is selected")),
    [api, selectedTicketId],
  );
  // Filing is local-only, like merge: the server repeats the capability check.
  const canCreateIssue = !remote && capabilities.includes("issue:create") && !offline;
  const createSelectedIssue = useCallback(
    async (commentId: string, issue: { title: string; body: string }) => {
      if (!selectedTicketId) throw new Error("No ticket is selected");
      const result = await api.createIssue(selectedTicketId, commentId, issue);
      // The comment carries the issue URL now; read it back so the rail shows the link.
      await loadComments(selectedTicketId).catch(() => undefined);
      return result;
    },
    [api, selectedTicketId, loadComments],
  );
  const notifications = useNotifications(openTicket, { canPush: remote, api });
  const dictation = useMemo<Dictation>(
    () => ({
      status: () => api.voice(),
      prepare: () => api.prepareVoice(),
      transcribe: (wav) => api.transcribe(wav),
    }),
    [api],
  );
  const [page, navigate] = usePage();
  // Profile is the Zelio Cloud account. Signed out (null, not the undefined of
  // "not read yet") there is no such page, so a saved link or a logout in a
  // terminal lands on the board instead of an empty Profile.
  useEffect(() => {
    if (page === "profile" && account === null) navigate("board");
  }, [page, account, navigate]);
  // Entering chat re-reads the thread list: titles and recency move with turns
  // sent from the (hidden) panel, and a thread minted elsewhere should appear.
  useEffect(() => {
    if (page !== "chat") return;
    void api
      .threads()
      .then(setThreads)
      .catch(() => undefined);
  }, [api, page]);
  const [panelOpen, setPanelOpen] = usePanelOpen();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  // Chat mode's thread list and selection. The panel (board page) writes into
  // the server's active conversation; chat addresses threads explicitly by id,
  // and this selection is also what the panel's turns land in while chat is
  // open — both surfaces are the same planner, seen two ways.
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() =>
    window.localStorage.getItem("zelio.activeThread"),
  );
  const threadLoadGeneration = useRef(0);
  // The active thread's environment, from its loaded conversation; the thread
  // list summary is the fallback before a load lands.
  const [activeEnvironment, setActiveEnvironment] = useState<"local" | "worktree">("local");
  // Project picked for the next new thread (null = home folder); selecting a
  // thread re-points it at that thread's project, so New thread starts there.
  const [chatProject, setChatProject] = useState<string | null>(() => {
    const saved = window.localStorage.getItem("zelio.chatProject");
    return saved && saved.trim() ? saved : null;
  });
  const chooseChatProject = useCallback((repo: string | null) => {
    setChatProject(repo);
    if (repo) window.localStorage.setItem("zelio.chatProject", repo);
    else window.localStorage.removeItem("zelio.chatProject");
  }, []);
  const refreshThreads = useCallback(() => {
    void api
      .threads()
      .then(setThreads)
      .catch(() => undefined);
  }, [api]);
  const selectThread = useCallback(
    (id: string) => {
      const generation = ++threadLoadGeneration.current;
      setActiveThreadId(id);
      window.localStorage.setItem("zelio.activeThread", id);
      setMessages([]);
      setPlan(null);
      void api
        .conversation(id)
        .then((conversation) => {
          if (generation !== threadLoadGeneration.current) return;
          setMessages(conversation.messages);
          setPlan(conversation.plan);
          setActiveEnvironment(conversation.environment ?? "local");
          chooseChatProject(conversation.repo ?? null);
        })
        .catch(() => undefined);
    },
    [api, chooseChatProject],
  );
  const newThread = useCallback(async () => {
    try {
      const lastEnvironment =
        window.localStorage.getItem("zelio.chatEnvironment") === "worktree" ? "worktree" : "local";
      const conversation = await api.newThread(lastEnvironment, chatProject);
      threadLoadGeneration.current += 1;
      setActiveThreadId(conversation.id);
      window.localStorage.setItem("zelio.activeThread", conversation.id);
      setMessages(conversation.messages);
      setPlan(conversation.plan);
      setActiveEnvironment(conversation.environment ?? lastEnvironment);
      refreshThreads();
    } catch {
      // The chat surface shows the failure on the next send; nothing to select yet.
    }
  }, [api, chatProject, refreshThreads]);
  const forkThread = useCallback(
    (id: string) => {
      void api
        .forkThread(id)
        .then((conversation) => {
          refreshThreads();
          selectThread(conversation.id);
        })
        .catch(() => undefined);
    },
    [api, refreshThreads, selectThread],
  );
  const threadMeta = useCallback(
    (
      id: string,
      patch: {
        title?: string;
        pinned?: boolean;
        archived?: boolean;
        environment?: "local" | "worktree";
        repo?: string | null;
      },
    ) => {
      if (patch.repo !== undefined) {
        // Re-dedicating a fresh thread: reflect it now, confirm on reply.
        chooseChatProject(patch.repo);
        setThreads((current) =>
          current.map((thread) =>
            thread.id === id ? { ...thread, repo: patch.repo ?? null } : thread,
          ),
        );
      }
      if (patch.environment) {
        window.localStorage.setItem("zelio.chatEnvironment", patch.environment);
        if (id === activeThreadId) setActiveEnvironment(patch.environment);
      }
      void api
        .threadMeta(id, patch)
        .then((summary) => {
          setThreads((current) =>
            current.map((thread) => (thread.id === summary.id ? summary : thread)),
          );
          if (patch.archived && id === activeThreadId) {
            const next = threads.find((t) => t.id !== id && !t.archived_at && t.id !== summary.id);
            if (next) selectThread(next.id);
            else {
              threadLoadGeneration.current += 1;
              setActiveThreadId(null);
              window.localStorage.removeItem("zelio.activeThread");
              setMessages([]);
              setPlan(null);
            }
          }
        })
        .catch(() => undefined);
    },
    [api, activeThreadId, chooseChatProject, selectThread, threads],
  );
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [repo, setRepo] = useState<RepoStatus | null>(null);
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [setup, setSetup] = useState<SetupConfig | null>(null);
  const [ticketDiff, setTicketDiff] = useState<{
    ticketId: string;
    diff: DiffSummary | null;
  } | null>(null);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  // Dismissed with something in it: the dialog stays mounted, so nothing typed or
  // planned is lost. Only memory holds it, so a reload starts clean.
  const [newTaskHidden, setNewTaskHidden] = useState(false);
  /** Every way into capture: a hidden dialog comes back as it was left. */
  const openNewTask = useCallback(() => {
    // Otherwise Enter would press the New task button behind the reopened dialog.
    if (newTaskHidden && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setNewTaskOpen(true);
    setNewTaskHidden(false);
  }, [newTaskHidden]);
  const [pairOpen, setPairOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [plannerSelectionError, setPlannerSelectionError] = useState<string | null>(null);
  /** Standing instructions, keyed by stage. An empty object means board defaults. */
  const [workflows, setWorkflows] = useState<Partial<Record<WorkflowStage, StageWorkflow>>>({});
  /** Manager proposals waiting for a person, newest first. */
  /** Board-scoped settings; absent until the first read lands. */
  const [settings, setSettings] = useState<BoardSettings | null>(null);
  const [workflowStage, setWorkflowStage] = useState<WorkflowStage | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  // A blocked ticket's Edit agents button closes the ticket for the editor and
  // reopens it after, so the person can mention @developer where they were.
  const [agentReturnTicket, setAgentReturnTicket] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .setup()
      .then((loaded) => {
        if (live) setSetup(loaded);
      })
      .catch(() => {
        // Older servers and transient setup reads should not break the board.
      });
    return () => {
      live = false;
    };
  }, [api, token]);

  useEffect(() => {
    if (!token && !remote) return;
    let live = true;
    api
      .profiles()
      .then((loaded) => {
        if (live) setProfiles(loaded);
      })
      .catch(() => {
        // The composer still accepts free text when the profile list fails.
      });
    return () => {
      live = false;
    };
  }, [api, token, remote]);

  const selectedRun = selectedTicketId ? runStatuses[selectedTicketId] : undefined;
  // A string, not the run object: the board hands out a fresh RunStatus on every
  // refresh, and an object dependency would refetch (and flash) the diff each time.
  const finishedRunKey =
    selectedRun && selectedRun.phase !== "running"
      ? `${selectedRun.runId}:${selectedRun.phase}`
      : undefined;

  // The changes card is lazy: opening a ticket should not pay for its diff, and
  // a reviewer run can be newer than the developer run that actually changed it.
  useEffect(() => {
    if (!selectedTicketId) {
      setTicketDiff(null);
      return;
    }
    let live = true;
    // A refetch for the same ticket keeps the diff on screen until the new one lands.
    setTicketDiff((current) => (current?.ticketId === selectedTicketId ? current : null));
    api
      .ticketDiff(selectedTicketId)
      .then((loaded) => {
        if (live) setTicketDiff({ ticketId: selectedTicketId, diff: loaded });
      })
      .catch(() => {
        if (live) setTicketDiff({ ticketId: selectedTicketId, diff: null });
      });
    return () => {
      live = false;
    };
  }, [api, selectedTicketId, finishedRunKey]);

  // A run finishing while the ticket is open is exactly when the card has
  // something new to show.
  useEffect(() => {
    if (!selectedTicketId) return;
    const run = runStatuses[selectedTicketId];
    if (!run || run.phase === "running") return;
    // The stored row now has the run's ending facts, tokens included.
    void loadComments(selectedTicketId).catch(() => undefined);
  }, [api, selectedTicketId, runStatuses, loadComments]);

  // The conversation lives on the server, so a reload (or a closed lid) comes
  // back to the same transcript and the same draft plan.
  useEffect(() => {
    if (!token) return;
    let live = true;
    const storedThread = window.localStorage.getItem("zelio.activeThread");
    api
      .conversation(storedThread ?? undefined)
      .then((conversation) => {
        if (!live) return;
        setMessages(conversation.messages);
        setPlan(conversation.plan);
        if (conversation.id) setActiveThreadId(conversation.id);
      })
      .catch(() => {
        if (!live) return;
        // A stored thread the server no longer knows (reset board, other
        // machine) must not strand chat on a dead id: fall back to active.
        if (!storedThread) return;
        window.localStorage.removeItem("zelio.activeThread");
        setActiveThreadId(null);
        void api
          .conversation()
          .then((conversation) => {
            if (!live) return;
            setMessages(conversation.messages);
            setPlan(conversation.plan);
            if (conversation.id) setActiveThreadId(conversation.id);
          })
          .catch(() => undefined);
      });
    return () => {
      live = false;
    };
  }, [api, token]);

  // Standing instructions are config: one read at startup, then kept in step by
  // the save below. There is no event stream for them and no reason for one.
  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .workflows()
      .then((loaded) => {
        if (live) setWorkflows(loaded ?? {});
      })
      .catch(() => {
        // An empty map is the board default; saving surfaces the real error.
      });
    return () => {
      live = false;
    };
  }, [api, token]);

  // Settings are read once; the Settings page writes through the same slot, so
  // the next wizard opens with the saved planner default.
  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .settings()
      .then((loaded) => {
        if (live) setSettings(loaded);
      })
      .catch(() => {
        // Defaults on the server still apply; the page shows the failure.
      });
    return () => {
      live = false;
    };
  }, [api, token]);

  const stageWorkflow = (stage: WorkflowStage): StageWorkflow =>
    workflows[stage] ?? emptyWorkflow();

  /**
   * Config, not board state: the server returns what it stored, and the column
   * marker changes only after that answer. A failed save leaves the old value.
   */
  const saveWorkflow = async (
    stage: WorkflowStage,
    next: StageWorkflow,
  ): Promise<StageWorkflow> => {
    const saved = await api.saveWorkflow(stage, next);
    setWorkflows((current) => ({ ...current, [stage]: saved }));
    return saved;
  };

  /**
   * Config again: the answer from the server is the new profile, and the board
   * keeps it so reopening the editor shows what was just saved. A refusal
   * throws before the list changes, leaving the old values in place.
   */
  const saveProfile = async (name: string, patch: ProfilePatch): Promise<AgentProfile> => {
    const saved = await api.updateProfile(name, patch);
    setProfiles((current) =>
      current.some((profile) => profile.name === saved.name)
        ? current.map((profile) => (profile.name === saved.name ? saved : profile))
        : [...current, saved],
    );
    return saved;
  };

  // The repo map is built at startup, and rebuilt when a turn finds the commit
  // moved. Poll while either is possible: a rebuild during a message is exactly
  // when the strip has something to say, and a stale "ready" would hide it.
  useEffect(() => {
    if (!token && !remote) return;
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
  }, [api, token, remote, planning]);

  /**
   * The panel's turn. It writes into the conversation the panel shows, so a
   * wizard turn must never come through here: see `startTask` below.
   */
  const runTurn = async (
    optimistic: string,
    ask: () => Promise<{ messages: ChatMessage[]; plan: Plan | null }>,
  ): Promise<Plan | null> => {
    // Optimistic: the message appears before the round-trip. The server keeps
    // it too, so a failed run leaves an honest record of what was asked.
    setMessages((current) => [...current, { role: "user", content: optimistic, kind: "message" }]);
    setPlanning(true);
    setPlanError(null);
    try {
      const conversation = await ask();
      setMessages(conversation.messages);
      setPlan(conversation.plan);
      // The run may have rebuilt the map (a new commit), and it has just left
      // the "indexing" state either way.
      void api
        .repo()
        .then(setRepo)
        .catch(() => undefined);
      return conversation.plan;
    } catch (cause) {
      setPlanError(cause instanceof Error ? cause.message : "the orchestrator failed");
      throw cause;
    } finally {
      setPlanning(false);
    }
  };

  const send = (text: string, answers?: PlanAnswer[]) => {
    // A chat turn carries the composer's own choice explicitly: the thread is
    // independent of the board's planner defaults, so changing the picker
    // changes the next turn even when the board setting says otherwise.
    const harness = plannerPick ?? initialPlannerHarness;
    const model = plannerModelPick ?? settings?.plannerModel ?? "";
    const thinking = plannerThinkingPick ?? settings?.plannerThinking ?? undefined;
    void runTurn(text, () =>
      api.send(
        text,
        answers,
        activeThreadId ?? undefined,
        [],
        thinking,
        model || undefined,
        harness || undefined,
      ),
    )
      .then(() => refreshThreads())
      .catch(() => undefined);
  };

  /**
   * Chat mode's turn: streams into the transcript as the agent writes, in chat
   * mode (board-free). The placeholder assistant message is replaced by the
   * stored conversation when the stream lands; switching threads abandons the
   * old stream's writes via the load generation.
   */
  const sendChat = (text: string, _answers?: PlanAnswer[]) => {
    const harness = plannerPick ?? initialPlannerHarness;
    const model = plannerModelPick ?? settings?.plannerModel ?? "";
    const thinking = plannerThinkingPick ?? settings?.plannerThinking ?? undefined;
    const generation = threadLoadGeneration.current;
    const threadId = activeThreadId ?? undefined;
    setMessages((current) => [
      ...current,
      { role: "user", content: text, kind: "message" },
      { role: "assistant", content: "", kind: "message" },
    ]);
    setPlanning(true);
    setPlanError(null);
    let buffered = "";
    let lastFlush = 0;
    const flush = (force = false) => {
      const now = Date.now();
      if (!force && now - lastFlush < 50) return;
      lastFlush = now;
      if (generation !== threadLoadGeneration.current) return;
      const reply = buffered;
      setMessages((current) =>
        current.map((message, index) =>
          index === current.length - 1 && message.role === "assistant"
            ? { ...message, content: reply }
            : message,
        ),
      );
    };
    void api
      .streamChat(text, {
        conversationId: threadId,
        thinking,
        model: model || undefined,
        harness: harness || undefined,
        onDelta: (delta) => {
          buffered += delta;
          flush();
        },
      })
      .then((conversation) => {
        if (generation !== threadLoadGeneration.current) return;
        flush(true);
        setMessages(conversation.messages);
        setPlan(conversation.plan);
        refreshThreads();
      })
      .catch((cause: unknown) => {
        if (generation !== threadLoadGeneration.current) return;
        setPlanError(cause instanceof Error ? cause.message : "the chat turn failed");
        if (!buffered) {
          setMessages((current) =>
            current.filter(
              (message, index) =>
                !(index === current.length - 1 && message.role === "assistant" && !message.content),
            ),
          );
        }
      })
      .finally(() => {
        if (generation === threadLoadGeneration.current) setPlanning(false);
      });
  };

  /**
   * The new-task wizard's turns, and the whole reason they are separate: they
   * run in their own conversation, so nothing here touches `messages`, `plan` or
   * the panel. Drafting a ticket is not a conversation with the orchestrator,
   * and the chat the person left has to look untouched when they come back.
   */
  const startTask = async (
    text: string,
    attachments: string[],
    thinking: ThinkingLevel,
    model: string,
    harness?: string,
  ): Promise<TaskTurn> => {
    const conversation = await api.newTask(text, attachments, thinking, model, harness);
    return { id: conversation.id, plan: conversation.plan };
  };

  const answerTask = async (
    session: string,
    text: string,
    answers: PlanAnswer[],
    attachments: string[],
    thinking: ThinkingLevel,
    model: string,
    harness?: string,
  ): Promise<TaskTurn> => {
    const conversation = await api.send(
      text,
      answers,
      session,
      attachments,
      thinking,
      model,
      harness,
    );
    return { id: conversation.id, plan: conversation.plan };
  };

  /**
   * Auto closes its dialog before any of this runs, so a failure has no dialog
   * to show it in. It lands in the banner under the header instead.
   */
  const quickTask = (card: DraftCard, screenshots: File[], plannerHarness: string) => {
    setQuickError(null);
    void (async () => {
      const attachments: string[] = [];
      let created = false;
      try {
        for (const file of screenshots) {
          // Sequential on purpose: the order the person attached them in.
          // oxlint-disable-next-line no-await-in-loop
          attachments.push((await api.uploadImage(file)).path);
        }
        const ticket = await createTicket(forBoard(card), attachments, {
          quick: true,
          plannerHarness,
        });
        created = true;
        // Confirming is permission to run, exactly as it is in the drafts dialog.
        await api.confirmTicket(ticket.id, { quick: true });
      } catch (cause) {
        if (!created && attachments.length) void api.deleteImages(attachments);
        const reason = cause instanceof Error ? cause.message : String(cause);
        setQuickError(
          created
            ? `"${card.title}" was created but could not be started: ${reason}`
            : `Auto could not create "${card.title}": ${reason}`,
        );
      }
    })();
  };

  const confirmTask = async (
    session: string,
    cards: DraftCard[],
    attachments: string[],
    options: { quick?: boolean; plannerHarness?: string } = {},
  ) => {
    let created = 0;
    const ids = new Map<string, string>();
    for (const card of inDependencyOrder(cards)) {
      // Sequential on purpose: a card is created after the ones it waits for,
      // otherwise in the order the cards appear, and each confirm is a separate
      // write to the same database. A card with `board` is created here with its
      // project repository set on the server.
      // oxlint-disable-next-line no-await-in-loop
      const ticket = await createTicket(withTicketIds(forBoard(card), ids), attachments, {
        ...options,
        conversationId: session,
      });
      ids.set(card.id, ticket.id);
      // oxlint-disable-next-line no-await-in-loop
      await api.confirmTicket(ticket.id, options);
      created += 1;
    }
    await api.planConfirmed({ created, kept: 0 }, session);
  };

  /**
   * Discarding drops the session's draft. The session row stays behind: it is
   * the record of what was asked and answered, and it is not in anyone's way
   * because the panel only ever reads its own conversation.
   */
  const discardTask = async (session: string, cards: DraftCard[]) => {
    if (cards.length === 0) return;
    await api.savePlan([], session);
  };

  // ⌘K reaches the palette from every page, including while a text field has
  // focus: it is a shortcut, not a character, and the projects field no longer
  // claims it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ⌘J toggles the bottom terminal panel; the listener lives here because the
  // panel is unmounted while it is hidden.
  useTerminalShortcut(() => setTerminalOpen((current) => !current));

  // `n` is capture without reaching for the mouse, and it stays out of the way
  // whenever a keystroke already belongs to something else.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "n" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented || isTextEntry(event.target)) return;
      if (selectedTicketId) return;
      event.preventDefault();
      openNewTask();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedTicketId, openNewTask]);

  const reset = async () => {
    setMessages([]);
    setPlan(null);
    setPlanError(null);
    try {
      const lastEnvironment =
        window.localStorage.getItem("zelio.chatEnvironment") === "worktree" ? "worktree" : "local";
      const conversation = await api.newThread(lastEnvironment, chatProject);
      threadLoadGeneration.current += 1;
      setActiveThreadId(conversation.id);
      window.localStorage.setItem("zelio.activeThread", conversation.id);
      setMessages(conversation.messages);
      setPlan(conversation.plan);
      refreshThreads();
    } catch (cause) {
      setPlanError(cause instanceof Error ? cause.message : "could not start a new chat");
    }
  };

  const savePlan = async (cards: DraftCard[]) => {
    const conversation = await api.savePlan(cards, activeThreadId ?? undefined);
    setPlan(conversation.plan);
  };

  const confirm = async (items: { card: DraftCard; checked: boolean }[]) => {
    // Ticked cards go straight to Todo; unticked ones are kept as drafts,
    // because "not yet" is not "no".
    const ids = new Map<string, string>();
    const ordered = inDependencyOrder(items.map((item) => item.card));
    for (const card of ordered) {
      // Sequential on purpose: a card is created after the ones it waits for,
      // otherwise in the order the cards appear, and each confirm is a separate
      // write to the same database.
      // oxlint-disable-next-line no-await-in-loop
      const ticket = await createTicket(withTicketIds(forBoard(card), ids), [], {
        conversationId: activeThreadId ?? undefined,
      });
      ids.set(card.id, ticket.id);
      // oxlint-disable-next-line no-await-in-loop
      if (items.find((item) => item.card === card)?.checked) await api.confirmTicket(ticket.id);
    }

    const created = items.filter((item) => item.checked).length;
    const conversation = await api.planConfirmed(
      { created, kept: items.length - created },
      activeThreadId ?? undefined,
    );
    refreshThreads();
    setMessages(conversation.messages);
    setPlan(conversation.plan);
  };

  const selectedTicket =
    [...tickets, ...archived].find((ticket) => ticket.id === selectedTicketId) ?? null;
  const developerProfile = profiles.find((profile) => profile.name === "developer") ?? null;

  /*
   * The planner choice is remembered per board. With planner choice enabled,
   * the card model catalog follows that planner harness; otherwise it follows
   * the developer profile.
   */
  const boardHarness = setup?.effectiveHarness ?? setup?.harness ?? "pi";
  const trustPlannerChoice = settings?.plannerChoiceEnabled ?? true;
  const initialPlannerHarness = settings?.plannerHarness || boardHarness;
  const [modelLists, setModelLists] = useState<Record<string, string[]>>({});
  // What each harness runs when given no model, so a picker names it rather
  // than saying "default". Null when the harness's settings do not say.
  const [modelDefaults, setModelDefaults] = useState<Record<string, string | null>>({});
  // Capture choices persist while the board remains mounted, even if no turn starts.
  const [plannerPick, setPlannerPick] = useState<string | null>(null);
  const [plannerModelPick, setPlannerModelPick] = useState<string | null>(null);
  const [plannerThinkingPick, setPlannerThinkingPick] = useState<ThinkingLevel | null>(null);
  const plannerSaveQueue = useRef(Promise.resolve());
  const plannerSaveSequence = useRef(0);
  const persistPlannerChoice = (patch: Partial<BoardSettings>) => {
    const sequence = ++plannerSaveSequence.current;
    const operation = plannerSaveQueue.current
      .catch(() => undefined)
      .then(() => api.saveSettings(patch));
    plannerSaveQueue.current = operation.then(
      (saved) => {
        if (sequence === plannerSaveSequence.current) {
          setSettings(saved);
          setPlannerSelectionError(null);
        }
      },
      (cause) => {
        if (sequence === plannerSaveSequence.current) {
          setPlannerSelectionError(
            cause instanceof Error ? cause.message : "Could not save the planner choice",
          );
        }
      },
    );
    return operation;
  };
  // A saved effort that a page changes (Settings, Edit agents) is the board's current
  // one, so it supersedes the effort picked in New task. A failed New task save leaves
  // its pick in place: only a change to the saved value clears it.
  const applyPageSettings = (saved: BoardSettings) => {
    if (saved.plannerThinking !== settings?.plannerThinking) setPlannerThinkingPick(null);
    setSettings(saved);
  };
  const runHarness =
    (trustPlannerChoice ? (plannerPick ?? initialPlannerHarness) : "") ||
    developerProfile?.harness.trim() ||
    boardHarness;
  // Asked once per harness per page load: `--list-models` spawns a process, and
  // the list does not change while the dialog is open and closed again.
  const listed = useRef(new Set<string>());
  useEffect(() => {
    if (!newTaskOpen && page !== "chat") return;
    const harnesses = new Set([
      boardHarness,
      runHarness,
      initialPlannerHarness,
      ...(plannerPick ? [plannerPick] : []),
    ]);
    for (const harness of harnesses) {
      if (listed.current.has(harness)) continue;
      listed.current.add(harness);
      void api
        .agentModels(harness)
        .then((list) => {
          setModelLists((current) => ({ ...current, [harness]: list.models }));
          setModelDefaults((current) => ({ ...current, [harness]: list.defaultModel ?? null }));
        })
        .catch(() => setModelLists((current) => ({ ...current, [harness]: [] })));
    }
  }, [api, newTaskOpen, page, boardHarness, runHarness, initialPlannerHarness, plannerPick]);
  // An empty model is the harness's own default; the machine setup names none.
  const runDefaults: RunDefaults = {
    plannerChoice: trustPlannerChoice,
    model: trustPlannerChoice ? "" : developerProfile?.model.trim() || "",
    thinking: developerProfile?.thinking ?? "low",
    models: modelLists[runHarness] ?? [],
    harness: runHarness,
    modelsFor: (harness) => modelLists[harness],
    defaultFor: (harness) => modelDefaults[harness] ?? undefined,
    onHarnessChange: (harness) => {
      if (listed.current.has(harness)) return;
      listed.current.add(harness);
      void api
        .agentModels(harness)
        .then((list) => {
          setModelLists((current) => ({ ...current, [harness]: list.models }));
          setModelDefaults((current) => ({ ...current, [harness]: list.defaultModel ?? null }));
        })
        .catch(() => setModelLists((current) => ({ ...current, [harness]: [] })));
    },
  };

  /**
   * A move this tab asked for is not news to the person who asked. The event
   * still arrives, so the map lets the detector spend it without a toast. A
   * pending entry that does not match the event is stale and is dropped.
   */
  const selfMoves = useRef(new Map<string, State>());
  const previousStates = useRef(new Map<string, State>());
  const boardSeen = useRef(false);

  /**
   * The board's only notification source. It watches the ticket list rather
   * than the raw stream so the same rule covers a person moving a card, an
   * agent moving its own card, and the allocator starting a queued ticket.
   */
  useEffect(() => {
    const previous = previousStates.current;
    const next = new Map<string, State>();

    for (const ticket of tickets) {
      next.set(ticket.id, ticket.state);
      const from = previous.get(ticket.id);
      if (!boardSeen.current || !from || from === ticket.state) continue;

      const pending = selfMoves.current.get(ticket.id);
      if (pending !== undefined) {
        selfMoves.current.delete(ticket.id);
        if (pending === ticket.state) continue;
      }

      notifications.notifyMove(ticket, from);
    }

    previousStates.current = next;
    boardSeen.current = true;
  }, [tickets, notifications.notifyMove]);

  /**
   * The board's one write. It is not optimistic: the card moves when the server
   * says it moved, and a refusal lands here as a line rather than a revert.
   */
  const move = (ticketId: string, to: State) => {
    if (offline) {
      setMoveError("Writes are disabled while the Mac is offline.");
      return;
    }
    selfMoves.current.set(ticketId, to);
    setMoveError(null);
    void api.transition(ticketId, to).catch((cause: unknown) => {
      if (selfMoves.current.get(ticketId) === to) selfMoves.current.delete(ticketId);
      setMoveError(cause instanceof Error ? cause.message : "could not move that ticket");
    });
  };

  /**
   * Empties Complete without deleting anything. Like a move, the board drops
   * the cards when the server's next snapshot arrives.
   */
  const archiveDone = () => {
    if (offline) {
      setMoveError("Writes are disabled while the Mac is offline.");
      return;
    }
    setMoveError(null);
    void api.archiveDone().catch((cause: unknown) => {
      setMoveError(cause instanceof Error ? cause.message : "could not archive completed tickets");
    });
  };

  // Only a valid response can confirm that this board has no repositories.
  const [repoList, setRepoList] = useState<{
    home: { name: string; root: string } | null;
    added: RepoEntry[];
    folderPicker: boolean;
  }>({ home: null, added: [], folderPicker: false });
  const [reposLoaded, setReposLoaded] = useState(false);
  const [reposError, setReposError] = useState(false);
  const refreshRepos = useCallback(async () => {
    try {
      const next = await api.repos();
      const validRepo = (value: unknown): value is { name: string; root: string } =>
        typeof value === "object" &&
        value !== null &&
        "name" in value &&
        typeof value.name === "string" &&
        "root" in value &&
        typeof value.root === "string";
      if (
        !next ||
        (next.home !== null && !validRepo(next.home)) ||
        !Array.isArray(next.repos) ||
        !next.repos.every(validRepo)
      ) {
        throw new Error("Invalid repository response");
      }
      setRepoList({
        home: next.home ?? null,
        added: Array.isArray(next.repos) ? next.repos : [],
        folderPicker: next.folderPicker === true,
      });
      setReposLoaded(true);
      setReposError(false);
      return {
        home: next.home ?? null,
        added: Array.isArray(next.repos) ? next.repos : [],
      };
    } catch {
      // Neither a failed read nor an invalid response confirms an empty list.
      setReposLoaded(false);
      setReposError(true);
      return null;
    }
  }, [api]);
  // The board tick moves whenever the revision does, and a repo change bumps it.
  // A phone never asks: the tunnel allowlist does not carry GET /api/repos, and
  // sessionChecked holds the first call until /api/me says which kind of tab this is.
  useEffect(() => {
    if (!sessionChecked || remote) return;
    void refreshRepos();
  }, [refreshRepos, boardTick, sessionChecked, remote]);
  const addRepo = useCallback(
    async (path: string) => {
      await api.addRepo(path);
      const next = await refreshRepos();
      if (next?.home === null && next.added.length > 0) navigate("board");
    },
    [api, navigate, refreshRepos],
  );
  const removeRepo = useCallback(
    async (name: string) => {
      await api.removeRepo(name);
      await refreshRepos();
    },
    [api, refreshRepos],
  );
  // Chat's "New folder…": pick a folder, add it as a repo (the same flow as
  // Repositories), and select it so the next thread acts on it.
  const pickNewProject = useCallback(async (): Promise<string | null> => {
    if (!repoList.folderPicker) return null;
    try {
      const path = await api.pickRepoFolder();
      if (!path) return null;
      const addedRepo = await api.addRepo(path);
      await refreshRepos();
      chooseChatProject(addedRepo.name);
      return addedRepo.name;
    } catch {
      await refreshRepos();
      return null;
    }
  }, [api, chooseChatProject, refreshRepos, repoList.folderPicker]);

  const chatProjects: ChatProjectOption[] = [
    ...(repoList.home ? [{ label: repoList.home.name, repo: null as string | null }] : []),
    ...repoList.added.map((item) => ({ label: item.name, repo: item.name as string | null })),
  ];
  const chatHomeLabel = repoList.home?.name ?? repo?.name ?? "This folder";
  const homeName =
    repoList.home?.name ||
    (repoList.added.length === 1 ? repoList.added[0]!.name : undefined) ||
    repo?.name ||
    "Zelio";
  // A phone has no repo list, so the repos its tickets name stand in for it.
  const addedNames = useMemo(
    () =>
      remote
        ? [...new Set(tickets.flatMap((ticket) => (ticket.repo ? [ticket.repo] : [])))].toSorted()
        : repoList.added.map((item) => item.name),
    [remote, repoList.added, tickets],
  );
  const fallbackRepoName =
    repoList.home === null && repoList.added.length === 1 ? repoList.added[0]!.name : null;
  const forBoard = useCallback(
    (card: DraftCard): DraftCard => {
      // A card drafted from a repo-dedicated thread belongs to that repo.
      const threadRepo = threads.find((t) => t.id === activeThreadId)?.repo ?? null;
      if (!card.board && threadRepo) return { ...card, board: threadRepo };
      if (repoList.home) return card;
      if (remote && !reposLoaded) return card;
      if (!reposLoaded) throw new Error("Still checking repositories. Try again in a moment.");
      if (card.board) {
        if (repoList.added.some((item) => item.name === card.board)) return card;
        throw new Error(`${card.board} is not available on this board.`);
      }
      if (repoList.added.length === 1) return { ...card, board: fallbackRepoName! };
      if (repoList.added.length > 1)
        throw new Error("Use Plan and choose a repository for each card before creating tickets.");
      throw new Error("Add a repository before creating tickets.");
    },
    [activeThreadId, fallbackRepoName, remote, repoList.added, repoList.home, reposLoaded, threads],
  );
  const repoScope = useMemo<RepoScope>(() => ({ homeName, addedNames }), [homeName, addedNames]);
  // A saved filter naming a repo that is gone (or a single-repo board) shows all.
  const [repoFilterValue, setRepoFilterValue] = useState<string>(readRepoFilter);
  const activeRepo =
    addedNames.length > 0 && [homeName, ...addedNames].includes(repoFilterValue)
      ? repoFilterValue
      : ALL_REPOS;
  const chooseRepo = useCallback((value: string) => {
    setRepoFilterValue(value);
    saveRepoFilter(value);
  }, []);
  const repoTickets = useMemo(
    () =>
      activeRepo === ALL_REPOS
        ? tickets
        : tickets.filter((ticket) => ticketRepoName(ticket, homeName) === activeRepo),
    [tickets, activeRepo, homeName],
  );
  const repoMoves = useMemo(
    () =>
      activeRepo === ALL_REPOS
        ? moves
        : moves.filter((motion) => ticketRepoName(motion.ticket, homeName) === activeRepo),
    [moves, activeRepo, homeName],
  );

  const byColumn = useMemo(
    () =>
      COLUMNS.map((column) => ({
        column,
        cards: cardsForColumn(column.id, repoTickets, repoMoves),
        incoming: repoMoves.filter((motion) => motion.phase === "out" && motion.to === column.id)
          .length,
      })),
    [repoTickets, repoMoves],
  );

  // A local tab is a shell: it needs the token. A phone is the Worker origin:
  // it has a session cookie, or it is waiting for one. Those are different
  // dead ends, and only one of them should offer a token field.
  const localHost =
    typeof window !== "undefined" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);

  if (!token && !localHost) {
    if (!sessionChecked) return <PairGate expired={false} />;
    if (!remote) return <PairGate expired={revoked} />;
  }

  if ((!token && !remote) || (token && unauthorized)) {
    return <TokenGate expired={unauthorized} onToken={setToken} />;
  }

  return (
    <BoardModeProvider
      value={{
        offline: Boolean(offline),
        lastSeen: offline?.lastSeen ?? null,
        lastUpdated,
        versionMismatch,
        canWrite,
        remote,
      }}
    >
      <RepoScopeContext.Provider value={repoScope}>
        <div className="app-shell flex h-full min-h-0">
          <Sidebar
            page={page}
            onNavigate={navigate}
            connected={connected}
            avatarUrl={account?.avatarUrl ?? null}
            signedIn={Boolean(account)}
            onPairPhone={() => setPairOpen(true)}
          />

          <div className="flex min-h-0 min-w-0 flex-1 flex-col pb-[calc(78px+env(safe-area-inset-bottom))] md:pb-0">
            <OfflineBanner
              offline={Boolean(offline)}
              liveDown={!liveUpdates && !offline}
              lastSeen={offline?.lastSeen ?? null}
              lastUpdated={lastUpdated}
              versionMismatch={versionMismatch}
            />
            {reposError && (
              <div
                role="alert"
                className="flex items-center gap-3 border-b border-danger-line bg-danger-soft px-4 py-2 text-[13px] text-danger-ink"
              >
                <span className="flex-1">
                  Could not load repositories. Check your connection and try again.
                </span>
                <button
                  type="button"
                  onClick={() => void refreshRepos()}
                  className="shrink-0 rounded px-2 py-1 hover:bg-picked"
                >
                  Retry
                </button>
              </div>
            )}
            {lastUpdated && !offline ? (
              <p className="flex items-center justify-between gap-3 border-b border-line/70 px-4 py-1 text-[11px] text-ink-faint">
                <span>Last updated {new Date(lastUpdated).toLocaleTimeString()}</span>
                {cliVersion ? <span>v{cliVersion}</span> : null}
              </p>
            ) : null}
            {page === "board" && (
              <>
                <TopBar
                  connected={connected}
                  repoName={repo?.name ?? "Zelio"}
                  repoFilter={{
                    value: activeRepo,
                    home: homeName,
                    added: addedNames,
                    onChange: chooseRepo,
                  }}
                  onSearch={() => setSearchOpen(true)}
                  onNewTask={openNewTask}
                  draftWaiting={newTaskHidden}
                  view="board"
                  onView={(next) => navigate(next)}
                  notifications={{
                    items: notifications.items,
                    unread: notifications.unread,
                    permission: notifications.permission,
                    canPush: remote,
                    push: notifications.push,
                    pushUnavailable: notifications.pushUnavailable,
                    iosInstallRequired: notifications.iosInstallRequired,
                    onMarkAllRead: notifications.markAllRead,
                    onClear: notifications.clear,
                    onEnable: () => void notifications.enableWebNotifications(),
                    onEnablePush: () => void notifications.enablePush(),
                    onDisablePush: () => void notifications.disablePush(),
                    onTestPush: () => void notifications.sendTestPush(),
                    onSelect: openTicket,
                  }}
                />

                {reposLoaded && repoList.home === null && repoList.added.length === 0 && (
                  <div className="flex items-center gap-3 border-b border-line bg-canvas px-4 py-3 text-[13px] text-ink-soft">
                    <span className="flex-1">
                      No projects yet. Add a repository to start working on tickets.
                    </span>
                    <button
                      type="button"
                      onClick={() => navigate("projects")}
                      className="shrink-0 rounded border border-line px-3 py-1.5 text-ink hover:bg-picked"
                    >
                      Add a project
                    </button>
                  </div>
                )}

                {(error || moveError) && (
                  <div className="border-b border-danger-line bg-danger-soft px-4 py-2 text-[13px] text-danger-ink">
                    {error ? `${error} — is the \`zelio\` process still running?` : moveError}
                  </div>
                )}

                {quickError && (
                  <div
                    role="alert"
                    className="flex items-center gap-3 border-b border-danger-line bg-danger-soft px-4 py-2 text-[13px] text-danger-ink"
                  >
                    <span className="min-w-0 flex-1">{quickError}</span>
                    <button
                      type="button"
                      onClick={() => setQuickError(null)}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[12px] hover:bg-picked"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {plannerSelectionError && (
                  <div
                    role="alert"
                    className="flex items-center gap-3 border-b border-danger-line bg-danger-soft px-4 py-2 text-[13px] text-danger-ink"
                  >
                    <span className="min-w-0 flex-1">
                      Planner choice was not saved: {plannerSelectionError}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPlannerSelectionError(null)}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[12px] hover:bg-picked"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/*
                 * The orchestrator is a sibling of the board, not an overlay: opening it
                 * narrows the columns and lets them scroll sideways, so nothing is ever
                 * hidden behind the panel while you are reading a ticket.
                 */}
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  <MobileTickets
                    tickets={repoTickets}
                    profiles={profiles}
                    runs={runStatuses}
                    records={runRecords}
                    costs={runCosts}
                    onSelect={openTicket}
                    onSearch={() => setSearchOpen(true)}
                  />
                  <main className="board-columns hidden min-h-0 min-w-0 flex-1 items-start gap-5 overflow-auto p-6 md:flex">
                    {byColumn
                      .filter(
                        ({ column, cards, incoming }) =>
                          column.id !== "blocked" || cards.length > 0 || incoming > 0,
                      )
                      .map(({ column, cards, incoming }) => (
                        <Column
                          key={column.id}
                          column={column}
                          cards={cards}
                          incoming={incoming}
                          runStatuses={runStatuses}
                          runRecords={runRecords}
                          runCosts={runCosts}
                          profiles={profiles}
                          comments={comments}
                          onSelect={openTicket}
                          onNewTask={openNewTask}
                          draftWaiting={newTaskHidden}
                          onMove={move}
                          workflow={
                            column.id === "in_progress" ? stageWorkflow("in_progress") : undefined
                          }
                          onEditWorkflow={
                            column.id === "in_progress"
                              ? () => setWorkflowStage("in_progress")
                              : undefined
                          }
                          onArchive={column.id === "done" ? archiveDone : undefined}
                          onEditAgent={
                            column.id === "in_progress" ? () => setAgentOpen(true) : undefined
                          }
                        />
                      ))}
                  </main>

                  {SHOW_ORCHESTRATOR &&
                    (panelOpen ? (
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
                        className="flex w-9 shrink-0 flex-col items-center gap-2.5 border-l border-line bg-surface py-3 text-ink-faint hover:bg-picked hover:text-ink"
                        aria-label="Open orchestrator"
                        aria-expanded={false}
                        title="Open orchestrator"
                      >
                        <ChevronsLeft className="size-4" />
                        <span className="rotate-180 text-[11.5px] font-medium tracking-wide [writing-mode:vertical-rl]">
                          Orchestrator
                        </span>
                      </button>
                    ))}
                </div>
              </>
            )}

            {page === "chat" && (
              <ChatPage
                threads={threads}
                activeThreadId={activeThreadId}
                messages={messages}
                plan={plan}
                busy={planning || turnStatus !== null}
                error={planError}
                repo={repo}
                status={turnStatus}
                canWrite={canWrite}
                onSelectThread={selectThread}
                onNewThread={() => void newThread()}
                onThreadMeta={threadMeta}
                onForkThread={forkThread}
                onSend={sendChat}
                onConfirm={confirm}
                onSavePlan={savePlan}
                onReset={() => void reset()}
                onNavigateBoard={() => navigate("board")}
                harness={plannerPick ?? initialPlannerHarness}
                model={plannerModelPick ?? settings?.plannerModel ?? ""}
                models={modelLists[plannerPick ?? initialPlannerHarness]}
                defaultModelLabel={modelDefaults[plannerPick ?? initialPlannerHarness] ?? undefined}
                thinking={plannerThinkingPick ?? settings?.plannerThinking ?? "high"}
                onHarnessChange={(harness) => {
                  setPlannerPick(harness);
                  runDefaults.onHarnessChange?.(harness);
                  const model =
                    harness === settings?.plannerHarness ? (settings.plannerModel ?? "") : "";
                  setPlannerModelPick(model);
                  void persistPlannerChoice({ plannerHarness: harness, plannerModel: model });
                }}
                onModelChange={(model) => {
                  setPlannerModelPick(model);
                  void persistPlannerChoice({
                    plannerHarness: plannerPick ?? initialPlannerHarness,
                    plannerModel: model,
                  });
                }}
                projects={chatProjects}
                homeLabel={chatHomeLabel}
                project={chatProject}
                onProjectChange={chooseChatProject}
                onNewFolder={repoList.folderPicker ? pickNewProject : null}
                environment={
                  threads.find((t) => t.id === activeThreadId)?.environment ?? activeEnvironment
                }
                onEnvironmentChange={(environment) => {
                  if (activeThreadId) threadMeta(activeThreadId, { environment });
                }}
                onThinkingChange={(level) => {
                  setPlannerThinkingPick(level);
                  void persistPlannerChoice({ plannerThinking: level });
                }}
              />
            )}
            {page === "home" && (
              <MobileHome
                tickets={tickets}
                onNavigate={navigate}
                onSearch={() => setSearchOpen(true)}
              />
            )}
            {page === "more" && <MobileMore onNavigate={navigate} signedIn={Boolean(account)} />}
            {page === "inbox" && (
              <NotificationBell
                inline
                connected={connected}
                items={notifications.items}
                unread={notifications.unread}
                permission={notifications.permission}
                canPush={remote}
                push={notifications.push}
                pushUnavailable={notifications.pushUnavailable}
                iosInstallRequired={notifications.iosInstallRequired}
                onMarkAllRead={notifications.markAllRead}
                onClear={notifications.clear}
                onEnable={() => void notifications.enableWebNotifications()}
                onEnablePush={() => void notifications.enablePush()}
                onDisablePush={() => void notifications.disablePush()}
                onTestPush={() => void notifications.sendTestPush()}
                onSelect={openTicket}
              />
            )}

            {page === "workflows" && (
              <WorkflowsPage workflows={workflows} onEdit={(stage) => setWorkflowStage(stage)} />
            )}
            {page === "projects" && (
              <ProjectsPage
                repo={repo}
                home={repoList.home}
                added={repoList.added}
                reposLoaded={reposLoaded}
                onOpenBoard={() => navigate("board")}
                onAddRepo={addRepo}
                onPickRepo={repoList.folderPicker ? api.pickRepoFolder : undefined}
                onRemoveRepo={removeRepo}
              />
            )}
            {page === "insights" && <InsightsPage api={api} />}
            {page === "integrations" && (
              <IntegrationsPage api={api} canManage={capabilities.includes("config:write")} />
            )}
            {page === "skills" && <SkillsPage api={api} />}
            {page === "profile" && account && <ProfilePage account={account} />}
            {page === "settings" && (
              <SettingsPage api={api} settings={settings} onSettings={applyPageSettings} />
            )}

            {/*
             * The terminal is a real shell on the Mac. The phone has no route to
             * one — the tunnel allowlist refuses it and the panel hides itself —
             * so this is local-only, like the Pair dialog.
             */}
            {!remote && capabilities.includes("terminal:write") && (
              <TerminalPanel open={terminalOpen} onClose={() => setTerminalOpen(false)} api={api} />
            )}
          </div>

          <MobileNav page={page} onNavigate={navigate} unread={notifications.unread} />

          {notifications.promptVisible && (
            <AlertPrompt
              onEnable={() => void notifications.enablePush()}
              onDismiss={notifications.dismissPushPrompt}
            />
          )}

          {pairOpen && <PairPhoneDialog api={api} onClose={() => setPairOpen(false)} />}

          {newTaskOpen && (
            <NewTaskDialog
              busy={planning || turnStatus !== null}
              status={turnStatus}
              indexing={Boolean(repo?.indexing)}
              homeRepoName={homeName}
              repoOptions={reposLoaded && repoList.home === null ? addedNames : undefined}
              workflow={stageWorkflow("in_progress")}
              defaultThinking={plannerThinkingPick ?? settings?.plannerThinking ?? "high"}
              plannerModel={plannerModelPick ?? settings?.plannerModel ?? ""}
              plannerHarness={plannerPick ?? initialPlannerHarness}
              plannerDefaultHarness={boardHarness}
              plannerDefaultModel=""
              plannerModelsFor={(harness) => modelLists[harness]}
              plannerDefaultFor={(harness) => modelDefaults[harness] ?? undefined}
              onPlannerHarness={(harness) => {
                setPlannerPick(harness);
                const model =
                  harness === settings?.plannerHarness ? (settings.plannerModel ?? "") : "";
                setPlannerModelPick(model);
                return persistPlannerChoice({ plannerHarness: harness, plannerModel: model }).then(
                  () => undefined,
                );
              }}
              onPlannerModel={(model) => {
                setPlannerModelPick(model);
                return persistPlannerChoice({
                  plannerHarness: plannerPick ?? initialPlannerHarness,
                  plannerModel: model,
                }).then(() => undefined);
              }}
              onPlannerThinking={(level) => {
                setPlannerThinkingPick(level);
                return persistPlannerChoice({ plannerThinking: level }).then(() => undefined);
              }}
              run={runDefaults}
              onStart={startTask}
              onAnswer={answerTask}
              onSavePlan={(session, cards) => api.savePlan(cards, session).then(() => undefined)}
              onConfirm={confirmTask}
              onQuick={quickTask}
              onQuestion={(turn) => {
                const question = turn.plan?.questions.find(
                  (question) => question.options.length > 0,
                );
                if (question) notifications.notifyPlannerQuestion(turn.id, question.text);
              }}
              onUpload={async (file) => (await api.uploadImage(file)).path}
              onForget={(paths) => api.deleteImages(paths)}
              onDiscard={discardTask}
              onClose={() => {
                setNewTaskOpen(false);
                setNewTaskHidden(false);
              }}
              hidden={newTaskHidden}
              onHide={() => setNewTaskHidden(true)}
              dictation={dictation}
            />
          )}

          {workflowStage && (
            <WorkflowEditor
              stage={workflowStage}
              workflow={stageWorkflow(workflowStage)}
              saved={hasWorkflow(stageWorkflow(workflowStage))}
              onSave={(next) => saveWorkflow(workflowStage, next)}
              onClose={() => setWorkflowStage(null)}
            />
          )}

          {agentOpen && developerProfile && (
            <AgentEditor
              api={api}
              profiles={profiles}
              settings={settings}
              onSettings={applyPageSettings}
              effectiveHarness={setup?.effectiveHarness ?? setup?.harness ?? "pi"}
              onSave={saveProfile}
              onClose={() => {
                setAgentOpen(false);
                if (agentReturnTicket) setSelectedTicketId(agentReturnTicket);
                setAgentReturnTicket(null);
              }}
            />
          )}

          {searchOpen && (
            <SearchPalette
              tickets={tickets}
              archived={archived}
              onOpen={openTicket}
              onClose={() => setSearchOpen(false)}
            />
          )}

          {selectedTicket && (
            <TicketDrawer
              key={selectedTicket.id}
              ticket={selectedTicket}
              comments={comments[selectedTicket.id] ?? []}
              run={runStatuses[selectedTicket.id]}
              workflow={stageWorkflow("in_progress")}
              runRecord={runRecords[selectedTicket.id]}
              diff={ticketDiff?.ticketId === selectedTicket.id ? ticketDiff.diff : null}
              diffLoading={ticketDiff?.ticketId !== selectedTicket.id}
              profiles={profiles}
              onComment={(text) => addComment(selectedTicket.id, text)}
              canWrite={canWrite && !selectedTicket.archived_at}
              canDelete={!remote}
              canMerge={capabilities.includes("pr:merge") && !offline}
              onLoadMergeOptions={loadSelectedMergeOptions}
              onMerge={mergeSelectedTicket}
              mergeRefreshKey={boardTick}
              onLoadChecks={!remote && !offline ? loadSelectedChecks : undefined}
              onFixCheck={!remote && !offline && canWrite ? fixSelectedCheck : undefined}
              canCreateIssue={canCreateIssue}
              onCreateIssue={createSelectedIssue}
              onDelete={async () => {
                // The delete removes the card from the board too; closing here means
                // the drawer is gone even when the live connection is down.
                const id = selectedTicket.id;
                await api.deleteTicket(id);
                setSelectedTicketId((current) => (current === id ? null : current));
              }}
              onHandOff={!remote ? () => api.handOff(selectedTicket.id) : undefined}
              onEditAgents={() => {
                setAgentReturnTicket(selectedTicket.id);
                setSelectedTicketId(null);
                setAgentOpen(true);
              }}
              onWorktree={!remote ? () => api.ticketWorktree(selectedTicket.id) : undefined}
              boardTickets={[...tickets, ...archived]}
              // Queued, so a full board starts it when a slot frees up.
              onStartNow={() => move(selectedTicket.id, "queued")}
              onClose={() => setSelectedTicketId(null)}
            />
          )}
        </div>
      </RepoScopeContext.Provider>
    </BoardModeProvider>
  );
}
