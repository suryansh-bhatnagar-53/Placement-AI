import type { RoundType } from "./interview.server";
import { computeOverallScore } from "./interview.server";

export type SavedAnswerScore = {
  technical_score: number | null;
  communication_score: number | null;
  completeness_score: number | null;
  confidence_score: number | null;
  answer_correct: boolean | null;
  supplemental_scores: unknown;
};

export type RoundScore = { type: RoundType; score: number | null };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteScore(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : null;
}

export function scoreInterviewRounds(
  rounds: Array<{ type: RoundType; questionIds: number[] }>,
  answerRows: Array<SavedAnswerScore & { question_id: number }>,
): { rounds: RoundScore[]; overall: number } {
  const scoredRounds = rounds.map(({ type, questionIds }) => {
    const ids = new Set(questionIds);
    const answers = answerRows.filter((answer) => ids.has(answer.question_id));
    let score: number | null = null;

    if (type === "coding" || type === "writing") {
      score = answers.some((answer) => answer.technical_score !== null)
        ? computeOverallScore(answers)
        : null;
    } else if (type === "domain_quiz") {
      score = questionIds.length
        ? Math.round(
            (answers.filter((answer) => answer.answer_correct === true).length /
              questionIds.length) *
              1000,
          ) / 10
        : null;
    } else {
      const values = answers
        .map((answer) => finiteScore(record(answer.supplemental_scores)?.["score"]))
        .filter((value): value is number => value !== null);
      score = values.length
        ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10
        : null;
    }

    return { type, score };
  });

  const available = scoredRounds.flatMap((round) => (round.score === null ? [] : [round.score]));
  const overall = available.length
    ? Math.round((available.reduce((sum, value) => sum + value, 0) / available.length) * 10) / 10
    : 0;
  return { rounds: scoredRounds, overall };
}