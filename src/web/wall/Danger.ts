import { Clock, Effect, Random, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { gameUrl } from "../games/routes.ts";
import { checksReady, deal, questionKey, squareOf, type Question, type Replay } from "./replay.ts";
import { MiniBoard, ReplayRef } from "./Tile.ts";

const Check = Schema.Struct({
  at: Schema.Number,
  takes: Schema.NullOr(Schema.Struct({ uci: Schema.String, san: Schema.String, square: Schema.String })),
});
const Questions = Schema.Array(Schema.Struct({ id: Schema.String, check: Check }));

export const DangerMessage = UiSchema.TaggedEnum({
  DealtRound: { questions: Questions, now: Schema.Number },
  PickedBoard: { index: Schema.Number },
  ClickedCheck: {},
  StoppedClock: { now: Schema.Number },
  ClickedNext: {},
  ClickedLeave: {},
});
export const DangerEvents = UiSchema.TaggedEnum({ Left: {} });

const Props = Schema.Struct({ replays: Schema.Array(ReplayRef) });

/** Draws the next nine boards. */
export class DealRound extends Command.Service<DealRound>()("wall/DealRound", {
  args: { replays: Schema.Array(ReplayRef), seen: Schema.Array(Schema.String) },
  success: DangerMessage,
}) {
  static readonly layer = this.toLayer(({ replays, seen }) => Effect.gen(function*() {
    yield* Effect.promise(checksReady);
    // One seed per round keeps the draw itself a plain function.
    let seed = yield* Random.nextIntBetween(1, 2 ** 31 - 1);
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    return DangerMessage.DealtRound({
      questions: deal(replays, new Set(seen), random), now: yield* Clock.currentTimeMillis,
    });
  }));
}
export class StopClock extends Command.Service<StopClock>()("wall/StopClock", { success: DangerMessage }) {
  static readonly layer = this.toLayer(() => Effect.map(Clock.currentTimeMillis, now => DangerMessage.StoppedClock({ now })));
}

const names: Record<string, string> = { P: "pawn", N: "knight", B: "bishop", R: "rook", Q: "queen" };
/** "Bxd5 takes your queen", from the position on the board. */
function takesText(replay: Replay, { check }: Question) {
  const piece = replay.pieces(check.at).find(p => !p.taken && p.square === squareOf(check.takes!.square));
  return `${check.takes!.san} takes your ${names[piece?.code[1] ?? ""] ?? "piece"}`;
}

export const score = (questions: readonly Question[], picked: readonly number[]) => {
  const danger = questions.filter(q => q.check.takes).length;
  const found = picked.filter(i => questions[i]?.check.takes).length;
  return { danger, found, wrong: picked.length - found };
};

export function verdict({ danger, found, wrong }: ReturnType<typeof score>) {
  if (found < danger) return `You found ${found} of ${danger}.`;
  return wrong ? `You found all ${danger}, with ${wrong} false ${wrong === 1 ? "alarm" : "alarms"}.` : `Perfect. You found all ${danger}.`;
}
/** What else there is to say about a round: safe boards tapped, and the time it took. */
export function detail({ found, danger, wrong }: ReturnType<typeof score>, ms: number | null) {
  const seconds = ms === null ? null : Math.max(1, Math.round(ms / 1000));
  return [
    found < danger && wrong ? (wrong === 1 ? "One board you tapped had nothing to win." : `${wrong} boards you tapped had nothing to win.`) : "",
    seconds === null ? "" : seconds === 1 ? "1 second." : `${seconds} seconds.`,
    "The red arrow is the reply you had to see coming.",
  ].filter(Boolean).join(" ");
}

export const Danger = Html.component({
  name: "DangerCheck",
  props: Props,
  model: Schema.Struct({
    questions: Questions,
    picked: Schema.Array(Schema.Number),
    shown: Schema.Boolean,
    started: Schema.Number,
    ms: Schema.NullOr(Schema.Number),
    seen: Schema.Array(Schema.String),
    total: Schema.Struct({ rounds: Schema.Number, danger: Schema.Number, found: Schema.Number, wrong: Schema.Number }),
  }),
  message: DangerMessage,
  events: DangerEvents,
}).make({
  init: $ => $.set({
    questions: [], picked: [], shown: false, started: 0, ms: null, seen: [], total: { rounds: 0, danger: 0, found: 0, wrong: 0 },
  }).run(DealRound.make({ replays: $.props.replays, seen: [] })),
  update: {
    DealtRound: ($, { questions, now }) => $.evolve({
      questions, started: now, ms: null, picked: [], shown: false,
      seen: seen => [...seen, ...questions.map(questionKey)],
    }),
    PickedBoard: ($, { index }) => $.model.shown || !$.model.questions[index] ? $.model : $.evolve({
      picked: picked => picked.includes(index) ? picked.filter(i => i !== index) : [...picked, index],
    }),
    ClickedCheck: ($) => {
      if ($.model.shown || !$.model.questions.length) return $.model;
      const { danger, found, wrong } = score($.model.questions, $.model.picked);
      return $.evolve({
        shown: true,
        total: t => ({ rounds: t.rounds + 1, danger: t.danger + danger, found: t.found + found, wrong: t.wrong + wrong }),
      }).run(StopClock.make());
    },
    StoppedClock: ($, { now }) => $.evolve({ ms: now - $.model.started }),
    ClickedNext: ($) => $.model.shown ? $.model.questions.length
      ? $.evolve({ questions: [] }).run(DealRound.make({ replays: $.props.replays, seen: $.model.seen })) : $.model : $.model,
    ClickedLeave: ($) => $.emit(DangerEvents.Left()),
  },
  subscriptions: ({ model }) => [
    HtmlSubscription.keySequences([
      ...model.questions.map((_, index) => ({ key: String(index + 1), message: DangerMessage.PickedBoard({ index }) })),
      // Enter on a focused button already presses it.
      { key: "c", message: DangerMessage.ClickedCheck() },
      { key: "n", message: DangerMessage.ClickedNext() },
      { key: "Escape", message: DangerMessage.ClickedLeave() },
    ]),
  ],
  view: (h, model) => {
    const byId = new Map(h.props.replays.map(r => [r.id, r]));
    const result = score(model.questions, model.picked);
    const { total } = model;
    return h.section.class("wl-danger").attr("aria-label", "Danger check").children(
      h.div.class("wl-ask").children(
        h.div.children(
          h.h2.attr("aria-live", "polite").children(model.shown ? verdict(result) : "Where can they win a piece?"),
          h.p.children(model.shown
            ? detail(result, model.ms)
            : "You’ve just moved on all nine boards. Tap every board where they can take a piece and come out ahead."),
        ),
        h.div.class("wl-actions").children(
          h.button.class("control quiet").attr("type", "button").on("click", DangerMessage.ClickedLeave()).children("Back to all games"),
          model.shown
            ? h.button.key("next").class("button-primary").attr("type", "button").on("click", DangerMessage.ClickedNext()).children("Next nine")
            : h.button.key("check").class("button-primary").attr("type", "button").on("click", DangerMessage.ClickedCheck())
              .children(model.picked.length ? `Check ${model.picked.length}` : "None in danger"),
        ),
      ),
      h.div.class("wl-nine").children(model.questions.map((question, index) => {
        const replay = byId.get(question.id);
        if (!replay) return null;
        const { takes, at } = question.check;
        const picked = model.picked.includes(index);
        const state = !model.shown ? undefined : takes ? (picked ? "found" : "missed") : picked ? "alarm" : "safe";
        return h.div.key(questionKey(question)).class("wl-q").attr("data-state", state).children(
          h.button.class("wl-pick").attrs({
            type: "button", "aria-pressed": picked ? "true" : "false", "aria-disabled": model.shown ? "true" : undefined,
            "aria-label": `Board ${index + 1}, you play ${replay.game.color}, last move ${replay.sans[at - 1]}`,
          }).on("click", DangerMessage.PickedBoard({ index })).children(
            MiniBoard(h, replay, at, model.shown && takes ? takes.uci : null),
          ),
          h.p.children(
            // Beside the board, never on it: it would hide a piece you need to see.
            h.b.children(String(index + 1)), " ",
            !model.shown ? `You played ${replay.sans[at - 1]}`
              : takes ? h.a.attr("href", gameUrl(question.id, at - 1)).children(takesText(replay, question))
              : "Nothing to win here"),
        );
      })),
      total.rounds > 0 && h.p.class("wl-total").children(
        `${total.rounds === 1 ? "1 round" : `${total.rounds} rounds`} · ${total.found} of ${total.danger} dangers found · ${total.wrong} false ${total.wrong === 1 ? "alarm" : "alarms"}`),
    );
  },
}).pipe(Component.provide(DealRound.layer), Component.provide(StopClock.layer));
