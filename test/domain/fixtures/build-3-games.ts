export const discoveries = [
  {
    game: "147453091542", ply: 29, branch: "best", played: "fxe6",
    fen: "r2q1rk1/ppp2pb1/3pN1pp/8/3pP2Q/3P1P1P/PPP3P1/R1B2RK1 b - - 0 15",
    line: ["Qxh4", "Nxf8", "Rxf8", "f4", "f5", "exf5"],
    explanation: "Qxh4 takes the queen on h4. If White takes the rook on f8 with Nxf8, Rxf8 recaptures the knight.",
  },
  {
    game: "147541385958", ply: 29, branch: "punishment", played: "exf6",
    fen: "r1b2rk1/p3pp1p/2p2Bp1/4p3/4P1n1/1PN5/P1P1BqPP/R2QR2K b - - 0 15",
    line: ["Bxg4", "Bxg4", "Qxg4", "Qxc2", "Qf3", "Rad8"],
    explanation: "Bxg4 takes the knight on g4. If Black takes the bishop on g4 with Bxg4, Qxg4 recaptures the bishop.",
  },
] as const;

// Chess.com 147457957422, through the second occurrence of the lesson.
export const repeatedLesson = `e4 d6 Bc4 Nf6 Qf3 g6 d3 Bg7 c3 O-O Nh3 Nc6 Ng5 Ne5 Qe3 Nxc4 dxc4 e5 O-O Ng4 Qf3 Bh6
Nh3 Bxc1 Rxc1 Be6 b3 a5 Na3 c6 Rd1 a4 b4 f5 exf5 Bxf5 Ng5 Qxg5 Rxd6 Rad8 Rxd8 Rxd8 Rf1 Rf8 h3 e4 Qg3 e3
hxg4 exf2+ Rxf2 Qc1+ Kh2 Bxg4 Rxf8+ Kxf8 Qf2+ Kg7 Qd4+ Kh6 Qxg4 Qxa3 Kh3 Qxa2 Kh4 Qa1 Qg5+ Kg7 Qe7+ Kh6 Qg5+ Kg7 Qe7+ Kh8`;
