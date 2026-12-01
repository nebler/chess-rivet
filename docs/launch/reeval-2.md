# December 9 launch recommendation

**Make the shared endgame the Rivet demo. If grove fits, give that same endgame a small, read-only replay repository.** Open one link in two sessions, play different legal moves, and refresh one board to show its own line coming back. Put “One Rivet actor per attempt” on screen as it happens. This satisfies the launch requirement using behavior the MVP already has to prove. The best optional grove beat is to clone the very position on screen and see two ways it played out. Keep the public hook “Can you win the position I threw?” and make the technology visible during the answer. [Product](/Users/noah/code/chess-rivet/docs/PRODUCT.md) · [MVP](/Users/noah/code/chess-rivet/docs/MVP.md)

## 1. Shared challenge with replayable lines

**Best fit.** Chess players already think in variations. Two people can start from the same endgame and compare where their play diverged. The original throw and a successful conversion are enough to make that comparison useful. Two boards changing independently read immediately in a muted clip. A terminal showing the same move in a cloned PGN gives developer viewers a second payoff. A public branch for every visitor would bury the useful lines, surprise visitors who assumed their games were private, and turn public traffic into an open-ended storage and cleanup problem.

**December 9 scope.** Use one grove repository actor for the one featured challenge. Put the approved position and replay context on its base commit. Make two named Git branches from that commit with the author's original continuation and a recorded conversion from a real MVP attempt. Export short, legal PGNs with setup headers as needed and verify both against the board, including the move history needed for draw adjudication in live play. Publish only curated chess data, with a read-only clone route scoped to this repo. Commit through grove's file API and serve its actual smart-HTTP clone. Pin the export to the same snapshot used by the live challenge. Keep play and attempt receipts in their existing Rivet actors, so a failed export cannot interrupt a game. No live branch writing or public fork endpoint is required to ship this slice.

Budget roughly half a day to a day once the real ending and deployment work, with compatibility the largest unknown. The workspace demo exercises commit, rewind, parallel actor forks and Git clone against one history, and checks clones with `git fsck --strict`. Its in-memory session metadata and local read-token setup are demo choices. Reuse the repository tooling and check the native addon on the intended host. A tiny, separate grove deployment on its tested pin is an option if loading it alongside the chess runtime consumes the recording window. Verify an actual fresh clone, correct SAN and legal PGN replay, through the same endpoint shown in the clip. Put the forkable-every-visitor version behind later evidence that people want to retain and share their lines. [Workspace demo](/Users/noah/code/ai/grove/demo/workspace/README.md) · [Repository actor](/Users/noah/code/ai/grove/packages/rivet/src/repo.ts)

## 2. Mistake bank and training history

“Git log of my blunders” is a good phrase for the developer audience. A portable set of annotated PGNs would let the owner revisit recurring mistakes in a familiar chess tool. In a fifteen-second clip, however, a log showing newly imported blunders mostly reproduces a list already visible in the coach. A changed due date is even less compelling as a diff. The player gets value from the drill and the recurrence report, with Git mainly providing portability and reproducibility.

A private snapshot export is perhaps a day once the bank works. Continuous version history requires stable filenames and ordering, owner-scoped clone credentials, replayable publication after interrupted writes, and a retention story for corrections and deletions. Anything exported can survive in an old commit or clone. Keep the bank's transactions as the authority for game import, verdict, and scheduling. Grove's expected-tip compare-and-set handles competing ref updates, while an export spanning chess and grove actors needs its own idempotency and recovery. No database forks are needed here. Too much of the week goes toward securing and reconciling a feature for one owner, and full auto-commit history risks feeling ornamental. [Chess architecture](/Users/noah/code/chess-rivet/docs/ARCHITECTURE.md) · [Store contract](/Users/noah/code/ai/grove/packages/store/README.md)

## 3. Analysis revisions

This is defensible versioning. The useful diff explains a decision such as “the deeper pass found a defense, so this drill was withdrawn,” with both lines replayable. Stable profile manifests and pinned evidence already support that inquiry. A split-screen board would help, but showing an engine setting change, a rerun, and its consequence takes most of the clip. A raw diff of scores and principal variations looks arbitrary without the chess explanation.

Exporting a pair of existing revisions is straightforward. Producing a meaningful pair for launch adds re-analysis, compute contention, comparison UI, and a case worth showing. The MVP has one pinned profile, so a second profile is new work. Existing shares and assignments must keep their original revision, and comparisons used for transfer measurement need like-for-like profiles. Grove adds history and clone, with zero need for Rivet forks, but duplicates the logical revision model unless the export has an audience. Save it for real review changes that players ask to inspect. [Chess architecture](/Users/noah/code/chess-rivet/docs/ARCHITECTURE.md)

## 4. Settings-only nemesis generations

A bot learning to set a trap the player actually misses could make a terrific short video. The evidence would be the changed move choice and a measured result on relevant positions. A commit changing an aggression setting alone supplies neither. This adds an opponent loop, policy evaluation, and guarded promotion beyond the Dec 9 scope, before any work on presenting a family tree. The agent demo demonstrates genuine competing workspaces scored from clones. A settings-only version can start with ordinary policy rows. Grove becomes materially more useful once candidates edit multiple artifacts and a winning generation must be inspected, reproduced or restored. [Product](/Users/noah/code/chess-rivet/docs/PRODUCT.md) · [Agent demo](/Users/noah/code/ai/grove/examples/agent-demo/README.md)

## Fork evidence and recording gate

A Git branch is a ref. A Rivet actor fork copies actor storage by lineage. Grove's repros report a roughly 100 ms transition retry, a refusal beyond depth 16, and slower first reads through deep ancestry on **3.1.1**, whereas chess pins **3.1.2-rc.9**. Treat those observations as risks to verify on the launch host. Depth measures ancestry, so siblings from one immutable parent stay shallow. A chained nemesis or recursive remix can exhaust it. Grove's repository path has a bounded copy fallback and its release remixes refuse at the limit. Neither path establishes a production latency promise for chess. If actual actor forks are tested later, use stable destination keys and reconcile ambiguous outcomes before accepting moves. The launch clip can use independently seeded actors and claim precisely that. [Rivet probes](/Users/noah/code/ai/grove/docs/rivet-notes.md) · [Grove roadmap](/Users/noah/code/ai/grove/ROADMAP.md)

By the Dec 7 freeze, keep grove in the recording only if clone and replay have passed on the intended endpoint. Preserve Dec 8 for recording and Dec 9 for regression fixes. Record real sessions from the release build. Use large captions and the same orientation throughout.

| Time | Picture and caption |
| --- | --- |
| 0–3s | Show the real ending and play the original losing move. “I was winning here.” |
| 3–7s | Open the challenge in two fresh sessions side by side. Make different legal moves. “Same position. Two Rivet actors.” |
| 7–11s | Refresh one session. Highlight its restored move list and the other board's different line. “Each actor saves its own game.” |
| 11–15s | Return to the board with “Can you win the position I threw?” If grove passed the gate, show a large, tight terminal crop alongside the board with a real clone and the two named replay branches. Label it “Replay both lines · grove on Rivet.” Otherwise keep the two boards and restored move list visible under the question. |

## Launch post

> I threw away this winning endgame on Chess.com. Can you finish it? Every attempt gets its own Rivet actor, so you can refresh and pick up where you left off. [challenge link]

If the replay repo is live and accessible from the challenge page, add “You can also git clone the original throw and a winning replay from grove.”
