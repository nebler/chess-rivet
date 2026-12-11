import { createEngineService } from "../../engines/service.ts";

/** One line of a multi-PV search, from the side to move. */
export interface Line {
  readonly move: string;
  /** Centipawns from the side to move (mates mapped to ±(10000 - distance)). */
  readonly cp: number;
  readonly mate: number | null;
  readonly pv: readonly string[];
}

export interface AnalyseOptions {
  readonly background?: () => boolean;
  readonly multiPv?: number;
  /** Node budget per search (default 200k). */
  readonly nodes?: number;
  /** Restrict to these UCI moves. */
  readonly searchMoves?: readonly string[];
}

/** Keep interactive analysis isolated from long imports, using the same supervised UCI workers. */
class AnalysisEngine {
  #service: ReturnType<typeof createEngineService> | undefined;
  async analyse(fen: string, options: AnalyseOptions = {}): Promise<readonly Line[]> {
    const engine = this.#service ??= createEngineService({ lanes: { background: { concurrency: 1 } } });
    const result = await engine.evaluate({
      fen, lane: options.background?.() ? "background" : "judge",
      multiPv: options.multiPv ?? 1, searchNodes: options.nodes ?? 200_000,
      searchMoves: options.searchMoves, deadlineMs: 30_000,
    });
    const lines = result.variations ?? [{ cp: result.cp, mate: result.mateIn, pv: result.pv }];
    return lines.flatMap(({ cp, mate, pv }) =>
      pv[0] ? [{ move: pv[0], cp, mate: mate ?? null, pv }] : []);
  }

  async close() {
    const service = this.#service;
    this.#service = undefined;
    await service?.close();
  }
}

export const analysisEngine = new AnalysisEngine();

/** Win chance (0-100) for the side whose cp this is; the Lichess logistic curve. */
export function winChance(cp: number): number {
  return Math.round(50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, cp)))) - 1));
}
