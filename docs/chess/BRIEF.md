# Chess-knowledge research brief

Today is 2026-12-01. We are building a chess training product (read ../PRODUCT.md, ../ARCHITECTURE.md, ../MVP.md)
whose core is a set of hand-written rules that turn a player's own games into training. Those rules encode chess
knowledge, and we want them grounded in what strong players, coaches, engine authors and existing tools actually do,
not invented. The player: ~687 Chess.com rapid, goal 1500+; 64% of blunders ignore an existing threat; 23 of 94 losses
were thrown from clearly winning simplified positions (>=90% win chance, at most six non-pawn non-king pieces, queens
included); London as White, Pirc/KID as Black.

Devour the internet on your topic: coaching books and articles (Heisman, de la Maza, Silman, Dvoretsky/Yusupov ideas,
ChessDojo), Lichess source code and blog posts (lichess-puzzler tagger cook.py, "learn from your mistakes", insights,
accuracy), Chess.com help pages/blog (Game Review, classifications), engine docs (Stockfish, lc0, Maia papers),
academic papers (chess skill, chunking, tactics training, spaced repetition), forum threads (Lichess, Chess.com,
Reddit r/chess, r/chessbeginners, TalkChess) and open-source tools (python-chess, shakmaty, chess.js, Aimchess-like
projects on GitHub). Cite URLs for every claim; separate verified facts from inference.

Deliverable: Markdown in this folder (file named in your task), 1500-2500 words, ending with **concrete,
implementable rule recommendations** for our hand-written modules (threat.ts, classify.ts, schedule.ts, explain.ts,
transfer.ts): exact definitions, thresholds, edge cases and test fixtures (FENs where possible). Write ONLY your file.
