# Developer-agent sandbox evaluation

**Status: experimental opt-in on macOS only.** Developer agents remain
unsandboxed by default. This change does not fix the default security exposure.
The existing shell guard alone is not an OS sandbox.

[Anthropic's sandbox runtime](https://github.com/anthropics/sandbox-runtime) is a
research preview that can wrap a whole process tree with macOS Seatbelt or Linux
bubblewrap and a network proxy. Wrapping the harness itself is necessary to cover
its built-in file tools as well as commands it starts. The Pi shell extension
alone cannot enforce that boundary. Codex developer turns request
`danger-full-access` within the outer sandbox when it is enabled.

Set `ZELIO_DEVELOPER_SANDBOX=1` in the trusted Zelio server environment to wrap
developer harness processes in srt. Unsupported platforms fail the run instead
of launching without the sandbox. The policy denies reads under `/Users`,
`/home`, `/private/tmp`, `/private/var` and `/Volumes`, reopening the worktree;
it allows writes there but denies `.git` and the sandbox policy directory.
It permits network access to `api.anthropic.com` and `api.openai.com` through
srt's proxy and does not allow host localhost or Unix sockets. Other paths remain
readable, so this is not a complete host read allowlist.

User-installed harnesses and their dependencies may live under denied paths.
For trusted host configuration only, `ZELIO_SANDBOX_READ_PATHS` accepts a JSON
array of existing absolute paths to reopen. These grants are readable by the
agent and its children, including credentials or configuration beneath them.
Never grant an entire home directory as a convenience. The harness inherits the
server environment, including any credentials there; network permissions can
also be used by the agent, not just by the harness. Inspect both before use.
Each run creates a private policy file outside the worktree and deletes it on
exit. Termination signals target the sandbox process group, but a deliberately
detached descendant may escape process-group cleanup.

This mode is not yet a fully functional replacement for ordinary developer
runs: local board reporting and Pi's result tool cannot reach the board, session
storage and sign-in may be unavailable, and many model providers are not on the
network allowlist. It may therefore fail to complete or resume tickets. Install
and test the relevant harness and credentials before relying on it. Planner and
other non-developer processes are not covered. On Linux and Windows this opt-in
currently fails closed. OS-level enforcement tests require a macOS host on
which srt can create its proxy sockets and invoke `sandbox-exec`.

## Integration constraints

- Reads are allowed by default. Deny broad host locations and re-allow only
  necessary paths; an empty `denyRead` does not isolate the workspace. Resolve
  symlinks and account for system paths, executable installations, credentials,
  and platform-specific path rules. On Linux some glob denials only cover paths
  present when wrapping, so a skipped or ineffective rule must not be accepted
  as a successful security policy.
- A linked worktree's `.git` file points into the repository's shared Git
  metadata. Granting write access to the shared Git directory can let an agent
  alter other branches, hooks, or configuration. The board commits after its
  verification; a sandbox design should not grant shared metadata write access
  just to make agent-side Git commands work. Git read access may still expose
  repository history and configuration.
- Pi sessions live under the board's `.zelio/sessions`; Claude and Codex use
  their own configuration and session locations. Reopening an entire user
  configuration directory can expose credentials, hooks, and MCP configuration;
  writable shared session directories can affect other runs. Isolate the state
  required for each run, and determine how authentication and session resume
  work without granting broad access.
- The board passes a local URL and run token to developer processes. On macOS,
  `allowLocalBinding` opens connections to every localhost port, not just the
  board. On Linux it does not expose the host's loopback at all. A restricted,
  authenticated communication channel is needed for board reporting; do not
  treat this option as a per-endpoint rule.
- The runtime's network restrictions require clients to use its proxy. Clients
  that ignore proxy settings may fail to connect, including harness model
  clients. Domain permissions, inherited credentials, proxy behavior and any
  host-provided proxy must be evaluated together. Allowing a domain does not
  prevent an agent from sending accessible data to that domain.
- Missing OS support, dependencies, invalid policy, or failed initialization
  must prevent the developer process from starting. Do not fall back to an
  unrestricted launch. Linux's Unix-socket protection also depends on seccomp;
  the runtime documents configurations where it warns and leaves sockets open.

Before claiming enforcement, exercise the real Pi, Claude and Codex launch paths
on each supported OS. Tests need to attempt direct reads and writes, child
process access, symlink traversal, shared Git mutation, user configuration and
MCP access, network and socket escape, and failure to initialize the sandbox.
They should also verify actual model connectivity, reporting and session resume.
OS sandboxing reduces exposure but is not a guarantee against hostile code or
vulnerabilities in the OS or runtime.
