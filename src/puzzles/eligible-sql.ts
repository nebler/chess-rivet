import { MOVE_TOLERANCE } from "../domain/threats.ts";
import { CONVERSION_WIN } from "../domain/classify-conversion.ts";

// Keep this predicate aligned with isTrainableMoment in src/puzzles/eligibility.ts.
export const eligible = `m.best_uci IS NOT NULL AND m.best_uci <> m.played_uci
  AND CASE WHEN m.kind='thrown-win' AND json_extract(m.evidence_json, '$.conversion.source') IS NOT NULL
    THEN json_extract(m.evidence_json, '$.conversion.source')='tablebase' OR m.after_win < ${CONVERSION_WIN}
    ELSE m.before_win - m.after_win > ${MOVE_TOLERANCE}
      OR (json_extract(m.evidence_json, '$.mateAfter') < 0 AND coalesce(json_extract(m.evidence_json, '$.mateBefore'), 0) >= 0)
    END
  AND json_extract(m.evidence_json, '$.bestLine[0].uci') = m.best_uci AND (
    json_extract(m.evidence_json, '$.classifierVersion')='game-sheet-v1' OR
    (m.kind='missed-threat' AND json_extract(m.evidence_json, '$.threat.uci') IS NOT NULL) OR
    (m.kind='thrown-win' AND json_extract(m.evidence_json, '$.conversion.source') IS NOT NULL) OR
    (m.kind='missed-tactic' AND json_array_length(m.motif) > 0
      AND json_array_length(m.evidence_json, '$.explanation') > 0) OR
    (m.kind='blunder' AND (
      json_type(m.evidence_json, '$.tacticalLesson') = 'true' OR
      (m.side IS NOT 'defend' AND json_type(m.evidence_json, '$.tacticalLesson') IS NULL AND (
        (m.best_san LIKE '%#' AND EXISTS (SELECT 1 FROM json_each(m.motif) WHERE value='mateIn1')) OR
        (json_array_length(m.evidence_json, '$.explanation') > 0 AND EXISTS (
          SELECT 1 FROM json_each(m.motif) WHERE value IN ('mateIn1','hangingPiece')
        ))
      ))
    ))
  )`;
