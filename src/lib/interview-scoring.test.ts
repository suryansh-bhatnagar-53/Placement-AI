import { describe, expect, it } from "vitest";
import { scoreInterviewRounds } from "./interview-scoring";

describe("interview round scores", () => {
  it("scores the domain quiz as correct answers divided by all quiz questions", () => {
    const answers = [true, true, true, true, true, true, true, false, false, false].map(
      (answer_correct, question_id) => ({
        question_id,
        answer_correct,
        technical_score: answer_correct ? 10 : 0,
        communication_score: answer_correct ? 10 : 0,
        completeness_score: answer_correct ? 10 : 0,
        confidence_score: answer_correct ? 10 : 0,
        supplemental_scores: null,
      }),
    );
    const result = scoreInterviewRounds(
      [{ type: "domain_quiz", questionIds: answers.map((answer) => answer.question_id) }],
      answers,
    );

    expect(result.rounds[0]?.score).toBe(70);
    expect(result.overall).toBe(70);
  });

  it("averages the four scored rounds equally and leaves failed AI judging unscored", () => {
    const rounds = [
      { type: "coding" as const, questionIds: [1] },
      { type: "case_study" as const, questionIds: [2] },
      { type: "behavioral" as const, questionIds: [3] },
      { type: "domain_quiz" as const, questionIds: [4] },
    ];
    const answers = [
      {
        question_id: 1,
        technical_score: 8,
        communication_score: 8,
        completeness_score: 8,
        confidence_score: 8,
        answer_correct: null,
        supplemental_scores: null,
      },
      {
        question_id: 2,
        technical_score: null,
        communication_score: null,
        completeness_score: null,
        confidence_score: null,
        answer_correct: null,
        supplemental_scores: { score: 80 },
      },
      {
        question_id: 3,
        technical_score: null,
        communication_score: null,
        completeness_score: null,
        confidence_score: null,
        answer_correct: null,
        supplemental_scores: { score: null, failed: true },
      },
      {
        question_id: 4,
        technical_score: 10,
        communication_score: 10,
        completeness_score: 10,
        confidence_score: 10,
        answer_correct: true,
        supplemental_scores: null,
      },
    ];

    const result = scoreInterviewRounds(rounds, answers);
    expect(result.rounds.map((round) => round.score)).toEqual([80, 80, null, 100]);
    expect(result.overall).toBe(86.7);
  });
});