# Agent replies and live mentions

Agent responses use ordinary comments in the ticket's shared conversation. The comment author is the active profile, and replies may link to the request they answer with `--reply-to`. An intermediate reply does not settle a run or change the ticket state.

While a run is active, a mention to the same profile is sent through the harness's live steering API when supported. A successful adapter response means the harness accepted the message; it does not claim the model has read or answered it. If the active run belongs to another profile or the adapter cannot accept steering, the comment remains saved and the UI explains that the person must mention the agent again after the run finishes.

Per-ticket run activity is shown in a collapsed activity disclosure. It shows harness-shaped progress and bounded tool activity, never private reasoning. Run completion, failure, cancellation and stall remain separate from ticket status.

Harness acceptance means accepted by the active turn, not yet answered by the agent. If an adapter cannot confirm acceptance, the comment stays saved and the person is told to mention the agent again after the run finishes.
