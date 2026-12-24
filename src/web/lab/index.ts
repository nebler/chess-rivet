import type { Credentials } from "../games/api.ts";
import { el, link } from "../games/dom.ts";
import "./lab.css";

const list = "/drills?mode=lab";
const lessons = [
  {
    id: "mate", name: "Mate or exit", diagram: " k ppp  R",
    cue: "Spot mate or find the king’s escape in five seconds.",
    load: () => import("./mate.ts"),
  },
  {
    id: "pin", name: "Change one move", diagram: " k  n  R ",
    cue: "Move the king and see why a pinned knight can move again.",
    load: () => import("./pin.ts"),
  },
  {
    id: "diagonal", name: "Rebuild the diagonal", diagram: "  r P B  ",
    cue: "Rewind the moves that opened a bishop’s path.",
    load: () => import("./diagonal.ts"),
  },
  {
    id: "nemesis", name: "The move Nemesis didn’t play", diagram: " n    R K",
    cue: "Test a defense against a familiar knight fork.",
    load: () => import("./nemesis.ts"),
  },
  {
    id: "king", name: "Hold the king", diagram: "  rPP  K ",
    cue: "Find mate, then compare your move with the game.",
    load: () => import("./king.ts"),
  },
];

// Decorative three-by-three crops keep the chooser distinct from a playable position.
function crop(diagram: string) {
  const box = el("span");
  box.className = "lab-crop";
  box.setAttribute("aria-hidden", "true");
  for (const piece of diagram) {
    const cell = el("span");
    if (piece !== " ") {
      const img = el("img");
      img.src = `/drills/pieces/${piece === piece.toUpperCase() ? "w" : "b"}${piece.toUpperCase()}.svg`;
      img.alt = "";
      cell.append(img);
    }
    box.append(cell);
  }
  return box;
}

export async function openLab(mount: HTMLElement, owner: Credentials, id: string | null) {
  const lesson = lessons.find(item => item.id === id);
  if (!lesson) {
    // The page shell adds the drawing tools. There is no board to draw on here.
    document.querySelector(".page-heading .board-tools")?.remove();
    const intro = el("header", el("h2", "Lab"), el("p", "Try five exercises on the board. Practice here won’t change your scores."));
    const choices = el("nav");
    choices.setAttribute("aria-label", "Exercises");
    for (const item of lessons) {
      const choice = link("", `${list}&lesson=${item.id}`);
      choice.append(crop(item.diagram), el("span", el("strong", item.name), el("span", item.cue)));
      choices.append(choice);
    }
    const chooser = el("section", intro, choices);
    chooser.className = "lab-chooser";
    mount.replaceChildren(chooser);
    return;
  }

  document.title = `${lesson.name} · Lab · Chess Sense`;
  const back = link("Back to Lab", list);
  const meta = el("span");
  const heading = el("header", back, el("h2", lesson.name), meta);
  const board = el("div");
  board.className = "lab-board";
  const panel = el("section");
  panel.className = "lab-panel";
  const exercise = el("section", heading, board, panel);
  exercise.className = `lab-exercise lab-${lesson.id}`;
  mount.replaceChildren(exercise);
  const { open } = await lesson.load();
  await open({ board, panel, meta, owner });
}
