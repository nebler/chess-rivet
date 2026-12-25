import { vocab } from "../vocab.ts";
import { foundations } from "./foundations.ts";
import { transfer, twin, consequences } from "./transfer.ts";
import { chapters, observations } from "./chapters.ts";
import { promptAtStep, promptKey } from "./prompts.ts";
import { askOnBoard, branchOnBoard, showPosition, paintMarks } from "./DecisionView.ts";
export { paintMarks };
import { headline, type Attempt, type Branch, type Decision, type Verdict } from "./decision.ts";
import { Chess, type Move, type Square } from "chess.js";
import { Stage } from "../analysis/shared/stage.ts";
import { button, el } from "../games/dom.ts";
import { walk, countRace, moveText } from "./walk.ts";
import { type Guide } from "./guides.ts";
import { course } from "./course.ts";

function row(...children: Node[]) {
  const r = el("div", ...children);
  r.className = "cs-row";
  return r;
}
/** The step's next action. On phones it stays anchored to the bottom of the screen. */
export function actions(...children: Node[]) {
  const r = row(...children);
  r.classList.add("cs-actions");
  return r;
}
/** Secondary tools, folded so the next action stays the obvious one. */
export function tools(label: string, ...children: Node[]) {
  const d = el("details", el("summary", label), el("div", ...children));
  d.className = "cs-tools";
  return d;
}
/** The way back, as on every page: a plain link on the left. It stays on this page, so nothing is loaded again. */
export function backLink(label: string, back: () => void) {
  const node = el("a", "← " + label);
  node.href = "/drills?mode=coach";
  node.className = "review-link cs-back";
  node.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    back();
  });
  return node;
}
/** Back control plus a title and a live status line. The status line never wraps, so the board never moves. */
export function lessonHead(back: HTMLElement, title: HTMLElement, meta: HTMLElement, ...cls: string[]) {
  meta.classList.add("cs-meta");
  const copy = el("div", title, meta);
  copy.className = "cs-head-copy";
  const head = row(back, copy);
  head.classList.add("cs-head", ...cls);
  return head;
}
/** A new step redraws the board; bring it back if the reader had scrolled past it. */
export function revealBoard(board: HTMLElement) {
  if (!board.isConnected) return;
  // Leave the site navigation and drawing tools just above the guide on short phones.
  const head = board.closest(".cs")?.querySelector(".cs-head");
  if (head && matchMedia("(max-width: 760px) and (max-height: 710px)").matches) {
    head.scrollIntoView({ block: "start", behavior: "instant" });
  } else if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
}
export function setMeta(meta: HTMLElement, text: string) {
  meta.textContent = text;
  meta.title = text;
}

export function guideView(
  g: Guide,
  back: () => void,
  practice: () => void,
  remember: (correct: boolean) => void,
  recall = false,
) {
  const lesson = course.find((l) => l.id === g.id)!;
  const board = new Stage(new Chess(lesson.fen).turn() === "w" ? "white" : "black", { coords: true });
  const chapter = chapters.find((c) => c.id === g.id)!;
  const title = el("h2", chapter.name);
  const meta = el("div");
  const head = lessonHead(backLink("Guides", back), title, meta, "cs-guide-head");
  const white = new Chess(lesson.fen).turn() === "w";
  const legend = row(el("span", "● Your plan"), el("span", "◆ Their idea"), el("span", "□ Key square"));
  legend.className = "cs-key";
  const position = el("div", board.el, legend);
  position.className = "cs-position";
  const panel = el("div");
  panel.className = "cs-panel";
  panel.setAttribute("aria-live", "polite");
  const routes = row();
  routes.classList.add("cs-routes");
  const area = el("div", position, el("div", routes, panel));
  area.className = "cs-play cs-guide";
  let active = 0,
    steps = walk(g, 0),
    index = 0;
  const name = (b: Chess) => (b.turn() === "w" ? "White" : "Black");
  function draw(b: Chess, label: string, last?: Move) {
    routes.hidden = false;
    showPosition(board, b, last);
    revealBoard(board.el);
    setMeta(meta, label);
    board.el.setAttribute("aria-label", label + " · " + (b.isGameOver() ? "Game over" : name(b) + " to move"));
  }
  const answered = new Set<string>();
  const recorded = chapter.game.split(" ").filter(Boolean);
  function recordedView(ply: number) {
    const game = new Chess(lesson.fen);
    for (const san of recorded.slice(0, ply)) game.move(san);
    draw(
      game,
      (white ? "You’re White" : "You’re Black") + " · Recorded game · " + ply + "/" + recorded.length,
    );
    legend.hidden = true;
    routes.hidden = true;
    const m = game.history({ verbose: true }).at(-1);
    if (m) {
      board.wash(m.from, m.to);
      const tone = (m.color === "w") === white ? "good" : "threat";
      if (m.piece === "n") board.knightArrow(m.from, m.to, tone);
      else board.arrow(m.from, m.to, tone);
    }
    const prev = button("Back", () => (ply ? recordedView(ply - 1) : intro()));
    const next = button(ply === recorded.length ? "Study the idea" : "Next move", () =>
      ply === recorded.length ? choose(0) : recordedView(ply + 1),
    );
    next.className = "button-primary";
    panel.replaceChildren(
      el("h3", m ? moveText(m) : "Before the decision"),
      el(
        "p",
        ply
          ? (observations[g.id]?.[ply - 1] ?? chapter.event)
          : "Follow the moves from the game. What would you expect the opponent to do next?",
      ),
      actions(prev, next),
    );
  }
  const examples = foundations[g.id] ?? [];
  function example(j: number, i: number) {
    const ex = examples[j]!;
    const b = new Chess(ex.fen);
    for (const [moves] of ex.steps.slice(1, i + 1))
      for (const san of moves.split(" ").filter(Boolean)) b.move(san);
    const [, reason, marks, question] = ex.steps[i]!;
    const last = b.history({ verbose: true }).at(-1);
    draw(b, ex.source + " · " + (last?.san ?? "Start") + " · " + (i + 1) + "/" + ex.steps.length);
    routes.hidden = true;
    legend.hidden = false;
    if (last) board.wash(last.from, last.to);
    const final = i === ex.steps.length - 1;
    const advance = () => {
      if (!final) example(j, i + 1);
      else if (examples[j + 1]) example(j + 1, 0);
      else choose(0);
    };
    const key = "example:" + j + ":" + i;
    if (question) {
      ask({
        title: ex.title,
        fen: b.fen(),
        decision: question,
        why: question.why,
        proof: reason,
        marks,
        key,
        retry: () => example(j, i),
        next: advance,
      });
      return;
    }
    paintMarks(board, b, marks.split(" "));
    const next = button(
      !final ? "Next move" : examples[j + 1] ? "Next example" : "Apply to the game",
      advance,
    );
    next.className = "button-primary";
    panel.replaceChildren(
      el("h3", ex.title),
      el("p", reason),
      actions(
        button(i ? "Back" : "Overview", () => (i ? example(j, i - 1) : intro())),
        next,
      ),
    );
  }
  /**
   * Ask one question on the current board. A wrong answer keeps it open; the explanation shows the
   * board proof (the position after a played answer) and continues to the next screen, so the
   * frame the question replaced is never shown again straight after it.
   */
  function ask(o: {
    title?: string;
    fen: string;
    decision: Decision;
    /** The lesson's own move, used when a move question is revealed. */
    lessonMove?: string | undefined;
    why: string;
    proof: string;
    marks: string;
    key: string;
    retry: () => void;
    next: () => void;
  }) {
    const d = o.decision;
    const mover = name(new Chess(o.fen));
    const orientation = white ? "White" : "Black";
    if (d.kind === "move") {
      const role = "Play as " + mover + " · " + orientation + " at bottom";
      setMeta(meta, role);
      board.el.setAttribute("aria-label", role + ". " + d.question);
    }
    // The question's own status line, restored after a what-if.
    const questionMeta = meta.textContent ?? "",
      questionLabel = board.el.getAttribute("aria-label") ?? "";
    const role = () => {
      setMeta(meta, questionMeta);
      board.el.setAttribute("aria-label", questionLabel);
    };
    /** Play a what-if line, then come back to `back` with whatever state it had. */
    function whatIf(br: Branch, back: { label: string; run: () => void }) {
      const labels = Array.from(legend.children, e => e.textContent);
      legend.children[0]!.textContent = "● " + orientation;
      legend.children[1]!.textContent = "◆ " + (orientation === "White" ? "Black" : "White");
      panel.replaceChildren(
        branchOnBoard({
          board,
          fen: o.fen,
          branch: br,
          orientation,
          setRole: (text) => setMeta(meta, text),
          back: {
            label: back.label,
            run: () => {
              labels.forEach((text, i) => {
                legend.children[i]!.textContent = text;
              });
              back.run();
            },
          },
        }),
      );
      revealBoard(board.el);
    }
    const asked = askOnBoard({
      board,
      fen: o.fen,
      decision: d,
      ...(o.lessonMove ? { example: o.lessonMove } : {}),
      onSolve: (a, v) => explain(a, v),
      onReveal: (a) => explain(a),
      onBranch: (br) => {
        // The question stays open: the same panel, hint state and first response come back.
        const question = Array.from(panel.childNodes);
        whatIf(br, {
          label: "Back to the question",
          run: () => {
            panel.replaceChildren(...question);
            role();
            asked.resume();
            asked.branch.focus({ preventScroll: true });
          },
        });
      },
    });
    function explain(a: Attempt, v?: Verdict) {
      board.playable(null);
      board.clear();
      answered.add(o.key);
      const shown = new Chess(o.fen);
      let alternate: string | undefined;
      if (d.kind === "move") {
        const m = shown.move(v?.label ?? o.lessonMove ?? d.answers[0]!);
        if (v && o.lessonMove && v.key !== o.lessonMove.replace(/[+#]+$/, "")) alternate = o.lessonMove;
        showPosition(board, shown);
        board.wash(m.from, m.to);
        const tone = mover === orientation ? "good" : "threat";
        if (m.piece === "n") board.knightArrow(m.from, m.to, tone);
        else board.arrow(m.from, m.to, tone);
        const label = (v ? "You played " : "Example · ") + m.san + " · " + (shown.isCheckmate() ? "Checkmate" : shown.isDraw() ? "Draw" : name(shown) + " to move");
        setMeta(meta, label);
        board.el.setAttribute("aria-label", label + " · " + orientation + " at bottom");
      } else board.set(o.fen);
      // A route's arrows belong only to its own position.
      if (!alternate) paintMarks(board, shown, o.marks.split(" ").filter(Boolean));
      if (v && d.kind === "square") board.ring(v.key, "good");
      const answer = d.kind === "choice" && !v ? d.options.find((x) => x.correct) : undefined;
      const notes = [
        ...(v?.note ? [el("p", v.note)] : []),
        ...(answer ? [el("p", el("strong", answer.label + ". "), answer.reason)] : []),
      ];
      const go = button(alternate ? "See " + alternate + " instead" : "Continue", o.next);
      go.className = "button-primary";
      // A side line the opponent may choose instead of the game move. Offered, labelled, never forced.
      const shownKey = d.kind === "move" ? shown.history().at(-1)?.replace(/[+#]+$/, "") : v?.key;
      const side = shownKey ? d.branches?.[shownKey] : undefined;
      const sideLine =
        side?.optional && !alternate
          ? [
              tools(
                "Other defenses",
                button(side.label, () => whatIf(side, { label: "Back to the guide", run: () => explain(a, v) })),
              ),
            ]
          : [];
      panel.replaceChildren(
        el("h3", v ? headline(a) + " · " + (alternate ? v.label : o.why) : "Here’s the connection"),
        ...notes,
        ...((alternate || d.kind === "choice") && notes.length ? [] : [el("p", o.proof)]),
        actions(
          button("Try again", () => {
            answered.delete(o.key);
            o.retry();
          }),
          go,
        ),
        ...sideLine,
      );
      go.focus({ preventScroll: true });
    }
    // Hint and reveal are secondary while the board takes the answer. They stay in the flow,
    // so a wrong-answer note above them is never hidden behind an anchored bar.
    const help = actions(asked.hint, asked.reveal);
    help.classList.add("cs-ask");
    panel.replaceChildren(
      el("small", o.title ? o.title + " · Pause and predict" : "Pause and predict"),
      el("h3", d.question),
      asked.message,
      asked.branch,
      ...(asked.choices ? [asked.choices] : []),
      help,
    );
    const focusTarget =
      asked.choices?.querySelector<HTMLButtonElement>("button") ??
      board.el.querySelector<HTMLButtonElement>('.an-key[tabindex="0"]');
    focusTarget?.focus({ preventScroll: true });
  }
  function intro() {
    Array.from(routes.children).forEach((btn) => btn.setAttribute("aria-pressed", "false"));
    const b = new Chess(lesson.fen);
    draw(
      b,
      (white ? "You’re White" : "You’re Black") +
        " · " +
        (lesson.game ? "Move " + b.moveNumber() : "Practice position"),
    );
    legend.hidden = true;
    routes.hidden = true;
    const begin = button("Start guide", () => {
      answered.clear();
      if (examples.length) example(0, 0);
      else choose(0);
    });
    begin.className = "button-primary";
    const choices = actions(begin);
    if (recorded.length) choices.prepend(button("Watch the game", () => recordedView(0)));
    const lead = el("small", chapter.concept);
    lead.className = "cs-tag";
    panel.replaceChildren(
      lead,
      el("p", chapter.intro),
      choices,
      tools(
        "Other ways in",
        ...(examples.length ? [button("Skip to the game decision", () => choose(0))] : []),
        button("Test yourself on a changed position", () => challenge()),
      ),
    );
  }
  const routeBar = () =>
    Array.from(routes.children).forEach((btn, k) => btn.setAttribute("aria-pressed", String(k === active)));

  function open(i: number, skip = false) {
    index = i;
    const f = steps[i]!;
    const b = new Chess(f.fen);
    const recordedHere = i > 0 && steps.slice(1, i + 1).every((s, j) => s.steps[0]?.san === recorded[j]);
    draw(
      b,
      (white ? "You’re White" : "You’re Black") +
        " · " +
        (recordedHere ? "Game" : "Example") +
        " · " +
        (f.steps[0]?.san ?? "Start"),
      f.steps.at(-1),
    );
    legend.hidden = false;
    const prompt = promptAtStep(g.id, steps, i);
    const key = prompt && promptKey(prompt);
    if (prompt && key && !skip && !answered.has(key)) {
      // Switching lines mid-question would abandon it; the tabs return with the explanation.
      routes.hidden = true;
      const just = f.steps.at(-1);
      if (just) board.wash(just.from, just.to);
      const coming = steps[i + 1]?.steps[0]?.san.replace(/[+#]+$/, "");
      ask({
        fen: f.fen,
        decision: prompt,
        lessonMove:
          prompt.kind === "move" ? prompt.answers.find((x) => x.replace(/[+#]+$/, "") === coming) : undefined,
        why: prompt.why,
        proof: prompt.proof,
        marks: prompt.marks,
        key,
        retry: () => open(i),
        next: () => (i < steps.length - 1 ? open(i + 1) : open(i, true)),
      });
      return;
    }
    const last = f.steps.at(-1);
    if (last) board.wash(last.from, last.to);
    paintMarks(board, b, f.marks);
    if (last && !f.marks.length) {
      const tone = (last.color === "w") === white ? "good" : "threat";
      if (last.piece === "n") board.knightArrow(last.from, last.to, tone);
      else board.arrow(last.from, last.to, tone);
    }
    const progress = el("div");
    progress.className = "cs-track";
    for (let n = 0; n < steps.length; n++) {
      const bar = el("i");
      if (n <= i) bar.className = "read";
      progress.append(bar);
    }
    const count = el("div", countRaceSafe());
    count.className = "cs-count";
    function countRaceSafe() {
      return g.id === "race" ? countRace(b) : "";
    }

    const prev = button("Back", () => (i ? open(i - 1) : intro()));
    const final = i === steps.length - 1;
    const next = button(!final ? "Next" : "Test the idea", () => {
      if (!final) open(i + 1);
      else challenge();
    });
    next.className = "button-primary";
    const extra: HTMLElement[] = [
      button("What if… play either side", () => explore(b)),
      button("Guide overview", intro),
    ];

    if (g.id === "push" && active === 1 && i === 1) {
      extra.unshift(
        button("See Kh7", () => {
          const alt = new Chess(f.fen);
          alt.move("Kh7");
          draw(alt, "Example · Kh7");
          routes.hidden = true;
          paintMarks(board, alt, ["!g8h7", "h4h6"]);
          panel.replaceChildren(
            el("h3", "The king gets there first"),
            el(
              "p",
              "Your rook guards h6, but the pawn itself blocks the rook’s path to h7. Black can stand in front of the pawn. Push with check first and the king never gets this turn.",
            ),
            actions(
              button("Back", () => open(i)),
              button("Check first", () => choose(0, 1)),
            ),
          );
        }),
      );
    }
    if (f.marks.length) {
      const squares = new Set(f.marks.flatMap((mark) => mark.match(/[a-h][1-8]/g) ?? []));
      for (const color of ["w", "b"] as const)
        for (const king of b.findPiece({ type: "k", color })) squares.add(king);
      const focus = button("Focus on marked pieces", () => {
        const on = focus.getAttribute("aria-pressed") !== "true";
        board.spotlight(on ? squares : null);
        focus.setAttribute("aria-pressed", String(on));
        focus.textContent = on ? "Show all pieces" : "Focus on marked pieces";
      });
      focus.setAttribute("aria-label", "Emphasize marked pieces and kings");
      focus.setAttribute("aria-pressed", "false");
      extra.unshift(focus);
    }
    const takeaway = el(
      "div",
      el("strong", "What changed?"),
      el("p", chapter.lesson),
      el("p", transfer[g.id]!.habit),
    );
    takeaway.className = "cs-rule";
    if (final) extra.unshift(prev);
    panel.replaceChildren(
      progress,
      ...(g.id === "race" ? [count] : []),
      el("h3", f.title),
      el("p", f.reason),
      actions(
        ...(final
          ? [button("Compare lines", () => choose(1 - active, g.id === "entry" ? 3 : 0)), next]
          : [prev, next]),
      ),
      ...(final ? [takeaway] : []),
      tools("More ways to study", ...extra),
    );
  }
  function challenge(original = false) {
    const t = transfer[g.id]!;
    const b = twin(g.id, !original);
    draw(b, (original ? vocab.guide : "Changed position") + " · " + name(b) + " to move");
    routes.hidden = true;
    legend.hidden = true;
    board.wash(t.from, t.to);
    board.ring(original ? t.from : t.to, "good");
    board.ring(original ? t.to : t.from, "played");
    const swap = button(original ? "Return to the question" : "Compare with guide", () =>
      challenge(!original),
    );
    if (original) {
      panel.replaceChildren(
        el("h3", "In the guide"),
        el(
          "p",
          "Look at " +
            t.from +
            ". What job does this piece have? Predict what changes if it stands on " +
            t.to +
            " instead.",
        ),
        actions(swap),
      );
      return;
    }
    const choices = t.options.map((label, j) =>
      button(label, () => {
        const correct = j === t.correct;
        remember(correct);
        const proof = t.proof.split(" ");
        function barrier(push: boolean) {
          const position = new Chess(twin("entry", true).fen());
          position.move(push ? "h5" : "Kc4");
          if (push) position.move("Kb3");
          draw(position, push ? "Pawn first · h5 Kb3" : "King first · Kc4");
          routes.hidden = true;
          legend.hidden = false;
          paintMarks(board, position, push ? ["!a4b3", "c5b4", "c5b5"] : ["c4b3", "c4b4", "c4b5"]);
          const swap = button(push ? "Hold with Kc4" : "Push h5 instead", () => barrier(!push));
          swap.className = "button-primary";
          panel.replaceChildren(
            el("h3", push ? "The king slips through" : "The door stays closed"),
            el(
              "p",
              push
                ? "From c5 you cover b4 and b5, but White went around you. The a-pawn is an outside passed pawn. It acts as a decoy, keeping your king busy while White crosses toward your pawns."
                : "Your king on c4 controls b3, b4 and b5. White cannot get around it with Kb3. If White steps back, mirror that step and keep the draw.",
            ),
            actions(
              button("Back", () => evidence(0)),
              swap,
            ),
          );
        }
        function evidence(n: number) {
          const position = new Chess(twin(g.id, true).fen());
          for (const m of proof.slice(0, n)) position.move(m);
          const last = position.history({ verbose: true }).at(-1);
          draw(position, "Changed position · " + (last?.san ?? "Before") + " · " + n + "/" + proof.length);
          routes.hidden = true;
          legend.hidden = false;
          if (last) {
            board.wash(last.from, last.to);
            paintMarks(board, position, [
              (last.color === (white ? "w" : "b") ? "" : "!") + last.from + last.to,
            ]);
            if (position.isCheckmate() && g.id === "back-rank")
              paintMarks(board, position, ["g3f2", "g3g2", "g3h2"]);
          } else paintMarks(board, position, t.marks.split(" "));
          const prev = button("Back", () => evidence(n - 1));
          prev.disabled = !n;
          const next = button(n === proof.length ? "Practice" : "See " + proof[n], () =>
            n === proof.length ? practice() : evidence(n + 1),
          );
          next.className = "button-primary";
          panel.replaceChildren(
            el(
              "h3",
              position.isCheckmate()
                ? "Checkmate · " + last!.san
                : n
                  ? moveText(last!)
                  : correct
                    ? "Right. Here’s why"
                    : "Look again · " + t.options[t.correct],
            ),
            el("p", n ? consequences[g.id]![n - 1]! : t.why),
            ...(n === proof.length
              ? [
                  Object.assign(el("div", el("strong", "Take this into Blitz"), el("p", t.habit)), {
                    className: "cs-rule",
                  }),
                ]
              : []),
            actions(prev, next),
            tools(
              "More",
              ...(g.id === "entry" ? [button("What if I push h5?", () => barrier(true))] : []),
              button("Return to guide", intro),
            ),
          );
        }
        evidence(0);
      }),
    );
    const list = el("div", ...choices);
    list.className = "cs-choices";
    swap.classList.add("quiet");
    panel.replaceChildren(
      el("small", "One change · Explain your choice to yourself"),
      el("h3", t.question),
      list,
      swap,
    );
  }
  function choose(j: number, start = 0) {
    active = j;
    steps = walk(g, j);
    routeBar();
    open(start);
  }
  function explore(b: Chess) {
    legend.hidden = true;
    const m = b.history({ verbose: true }).at(-1);
    draw(b, "Try both sides · " + (b.isGameOver() ? "Game over" : name(b) + " to move"));
    const heading = el("h3", m ? m.san : "Play either line yourself");
    const text = el(
      "p",
      "Play a move to see who could take it. Try the recapture too. This board is unscored.",
    );
    if (m) {
      board.wash(m.from, m.to);
      const takes = b.moves({ verbose: true }).filter((r) => r.to === m.to && r.captured);
      paintMarks(
        board,
        b,
        takes.map((t) => "!" + t.from + t.to),
      );
      text.textContent = b.isCheckmate()
        ? "Checkmate. There’s no legal answer."
        : b.isDraw()
          ? "Draw."
          : takes.length
            ? name(b) +
              " can take on " +
              m.to +
              " with " +
              takes.map((t) => t.san).join(" or ") +
              ". Play it to check the trade."
            : name(b) + " has no legal capture on " + m.to + " right now. Look for checks or another target.";
    }
    const undo = button("Undo", () => {
      b.undo();
      explore(b);
    });
    undo.disabled = !m;
    panel.replaceChildren(
      heading,
      text,
      actions(
        undo,
        button("Return to guide", () => open(index)),
      ),
    );
    if (!b.isGameOver())
      board.playable({
        color: b.turn(),
        onMove: (move) => {
          b.move(move);
          explore(b);
        },
      });
  }
  g.routes.forEach((route, j) => routes.append(button(route.label, () => choose(j))));
  if (recall) challenge();
  else intro();
  return [head, area];
}
