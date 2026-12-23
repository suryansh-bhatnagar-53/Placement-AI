import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import {
  buildRoadmapItems,
  computeOverallScore,
  pickQuestions,
  ROUND_COUNTS,
  ROUND_TIMERS,
  severityFor,
  TIMER_SECONDS,
  TOPIC_LABELS,
  topicAverages,
  type Role,
  type RoundType,
  type RoadmapItem,
} from "./interview.server";
import { scoreInterviewRounds } from "./interview-scoring";
import { judgeAnswer, judgeBehavioral, judgeCaseStudy } from "./judging.server";

const StartSchema = z.object({
  role: z.enum(["SE", "ML", "DA", "PM", "BA", "CE"]),
  languages: z.array(z.enum(["C", "CPP", "PYTHON", "JAVA", "none"])).min(1),
});

const AnswerSchema = z.object({
  session_id: z.string().uuid(),
  position: z.number().int().min(0),
  answer: z.string(),
  time_taken_seconds: z.number().int().min(0).max(3600),
  timed_out: z.boolean(),
});

export const startInterview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => StartSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: roleConfig, error: roleError } = await context.supabase
      .from("interview_role_config")
      .select("rounds, uses_code")
      .eq("role", data.role)
      .single();
    if (roleError || !roleConfig) throw new Error("Interview role configuration is unavailable.");
    const allowedRounds = new Set<RoundType>(["coding", "writing", "case_study", "behavioral", "domain_quiz"]);
    const configuredRounds = Array.isArray(roleConfig.rounds)
      ? roleConfig.rounds.filter((round): round is RoundType => typeof round === "string" && allowedRounds.has(round as RoundType))
      : [];
    if (configuredRounds.length !== 4 || new Set(configuredRounds).size !== 4) {
      throw new Error("This role does not have four valid interview rounds configured.");
    }
    if (configuredRounds.includes("coding") && !roleConfig.uses_code) {
      throw new Error("Coding rounds are reserved for technical roles.");
    }
    const nonCodingRole = ["DA", "PM", "BA"].includes(data.role);
    if (nonCodingRole && (data.languages.length !== 1 || data.languages[0] !== "none")) {
      throw new Error("Choose English (Plain Language) for this role.");
    }
    if (!nonCodingRole && data.languages.some((language) => language === "none")) {
      throw new Error("Choose a programming language for this role.");
    }

    const roundQuestionIds: Record<string, number[]> = {};
    const questionIds: number[] = [];
    for (const roundType of configuredRounds) {
      const questions = await pickQuestions(context.supabase, data.role, data.languages, roundType);
      if (questions.length !== ROUND_COUNTS[roundType]) {
        throw new Error(`Not enough questions are available for the ${roundType.replaceAll("_", " ")} round.`);
      }
      roundQuestionIds[roundType] = questions.map((question) => question.id);
      questionIds.push(...questions.map((question) => question.id));
    }

    const { data: session, error } = await context.supabase
      .from("sessions")
      .insert({
        user_id: context.userId,
        role: data.role,
        languages: data.languages,
        round_type: configuredRounds[0] ?? "writing",
        question_ids: questionIds,
        round_question_ids: roundQuestionIds,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    return { session_id: session.id, question_count: questionIds.length, round_count: configuredRounds.length };
  });

export const getSessionState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ session_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: session, error } = await context.supabase
      .from("sessions")
      .select("*")
      .eq("id", data.session_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!session) throw new Error("Interview not found");

    const ids = (session.question_ids as number[]) ?? [];
    const storedRoundIds = (session.round_question_ids as Record<string, number[]>) ?? {};
    const roundIds = Object.keys(storedRoundIds).length
      ? storedRoundIds
      : { [session.round_type]: ids };
    const rounds = Object.entries(roundIds).map(([type, questionIds]) => ({
      type: type as RoundType,
      question_ids: questionIds,
      timer_seconds: ROUND_TIMERS[type as RoundType],
    }));
    const { data: bank } = await context.supabase
      .from("questions")
      .select("id, text, type, difficulty, topic, language, options")
      .in("id", ids.length ? ids : [-1]);
    const byId = new Map((bank ?? []).map((q) => [q.id, q]));
    const roundTypeByQuestionId = new Map<number, RoundType>();
    for (const round of rounds) {
      for (const questionId of round.question_ids) roundTypeByQuestionId.set(questionId, round.type);
    }
    const questions = ids.flatMap((id, position) => {
      const question = byId.get(id);
      const round_type = roundTypeByQuestionId.get(id);
      return question && round_type
        ? [{ ...question, position, round_type, round_index: rounds.findIndex((round) => round.type === round_type) }]
        : [];
    });

    const { data: answers } = await context.supabase
      .from("answers")
      .select("position, answer_correct")
      .eq("session_id", session.id);

    return {
      session: {
        id: session.id,
        status: session.status,
        round_type: session.round_type,
        role: session.role,
      },
      rounds,
      questions,
      answered: (answers ?? []).map((a) => ({ position: a.position, correct: a.answer_correct })),
      timer_seconds: TIMER_SECONDS,
    };
  });

export const submitAnswer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => AnswerSchema.parse(input))
  .handler(async ({ data, context }) => {
    if (data.answer.trim().length === 0 && !data.timed_out) {
      throw new Error("Answer cannot be empty");
    }

    const { data: session } = await context.supabase
      .from("sessions")
      .select("id, status, role, question_ids, round_question_ids")
      .eq("id", data.session_id)
      .maybeSingle();
    if (!session) throw new Error("Interview not found");
    if (session.status !== "in_progress") throw new Error("This interview is already closed");

    const ids = (session.question_ids as number[]) ?? [];
    const questionId = ids[data.position];
    if (questionId === undefined) throw new Error("Question not found");
    const roundIds = (session.round_question_ids as Record<string, number[]>) ?? {};
    const roundType = (Object.entries(roundIds).find(([, questionIds]) => questionIds.includes(questionId))?.[0] ?? "writing") as RoundType;
    const selectedRoundIds = roundIds[roundType] ?? [];

    const { data: question } = await context.supabase
      .from("questions")
      .select("id, text, sample_answer, topic, language, type, options, correct_option")
      .eq("id", questionId)
      .single();
    if (!question) throw new Error("Question not found");
    const isQuiz = roundType === "domain_quiz";
    const parsedChoice = isQuiz && data.answer.trim() !== "" ? Number(data.answer) : null;
    const optionList = Array.isArray(question.options) ? question.options : [];
    if (isQuiz && !data.timed_out && (!Number.isInteger(parsedChoice) || parsedChoice === null || parsedChoice < 0 || parsedChoice >= optionList.length)) {
      throw new Error("Choose an answer before continuing.");
    }
    const answerCorrect = isQuiz
      ? parsedChoice !== null && question.correct_option !== null && parsedChoice === question.correct_option
      : null;
    const storedAnswer = isQuiz && parsedChoice !== null ? String(parsedChoice) : data.answer;
    let judgement = {
      technical_score: null as number | null,
      communication_score: null as number | null,
      completeness_score: null as number | null,
      confidence_score: null as number | null,
      feedback: "",
    };
    let supplementalScores: Record<string, unknown> | null = null;

    if (roundType === "case_study") {
      const evaluated = await judgeCaseStudy({
        role: session.role,
        scenario: question.text,
        idealAnswer: question.sample_answer,
        answer: data.answer.trim() || "(no answer submitted)",
        timedOut: data.timed_out,
      });
      supplementalScores = {
        score: evaluated.score,
        dimensions: evaluated.scores,
        dominant_trait: null,
      };
      judgement = {
        ...judgement,
        technical_score: evaluated.score === null ? null : evaluated.score / 10,
        feedback: evaluated.feedback,
      };
    } else if (roundType === "behavioral") {
      const evaluated = await judgeBehavioral({
        question: question.text,
        answer: data.answer.trim() || "(no answer submitted)",
        timedOut: data.timed_out,
      });
      supplementalScores = {
        score: evaluated.score,
        traits: evaluated.traits,
        dominant_trait: evaluated.dominant_trait,
      };
      judgement = {
        ...judgement,
        technical_score: evaluated.score === null ? null : evaluated.score / 10,
        feedback: evaluated.feedback,
      };
    } else if (isQuiz) {
      judgement = {
        ...judgement,
        technical_score: answerCorrect ? 10 : 0,
        feedback: answerCorrect ? "Correct answer." : "Review the correct choice and explanation below.",
      };
    } else {
      judgement = await judgeAnswer({
        question: question.text,
        sampleAnswer: question.sample_answer,
        answer: data.answer.trim() || "(no answer submitted)",
        timedOut: data.timed_out,
        language: question.language,
        topic: question.topic,
      });
    }

    const { error } = await context.supabase.from("answers").upsert(
      {
        session_id: session.id,
        user_id: context.userId,
        question_id: question.id,
        position: data.position,
        user_text: storedAnswer,
        time_taken_seconds: data.time_taken_seconds,
        timed_out: data.timed_out,
        technical_score: judgement.technical_score,
        communication_score: judgement.communication_score,
        completeness_score: judgement.completeness_score,
        confidence_score: judgement.confidence_score,
        feedback: judgement.feedback,
        model_answer: question.sample_answer,
        supplemental_scores: supplementalScores,
        answer_correct: answerCorrect,
      },
      { onConflict: "session_id,position" },
    );
    if (error) throw new Error(error.message);

    return {
      is_last: data.position >= ids.length - 1,
      is_round_last: data.position >= ids.length - 1 || selectedRoundIds.includes(ids[data.position + 1] ?? -1) === false,
      round_type: roundType,
      answer_correct: answerCorrect,
      supplemental_scores: supplementalScores,
      scores: {
        technical: judgement.technical_score,
        communication: judgement.communication_score,
        completeness: judgement.completeness_score,
        confidence: judgement.confidence_score,
      },
      feedback: judgement.feedback,
    };
  });

export const abortInterview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ session_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("sessions")
      .update({ status: "aborted", ended_at: new Date().toISOString() })
      .eq("id", data.session_id)
      .eq("status", "in_progress");
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const finishInterview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ session_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const supabase = context.supabase;
    const { data: session } = await supabase
      .from("sessions")
      .select("id, role, status, overall_score, round_type, question_ids, round_question_ids")
      .eq("id", data.session_id)
      .maybeSingle();
    if (!session) throw new Error("Interview not found");

    const { data: answers } = await supabase
      .from("answers")
      .select("question_id, technical_score, communication_score, completeness_score, confidence_score, answer_correct, supplemental_scores")
      .eq("session_id", session.id);
    const rows = answers ?? [];
    const storedRoundIds = (session.round_question_ids as Record<string, number[]>) ?? {};
    const configuredRounds = Object.entries(storedRoundIds).map(([type, questionIds]) => ({
      type: type as RoundType,
      questionIds,
    }));
    const roundScores = scoreInterviewRounds(
      configuredRounds.length
        ? configuredRounds
        : [{ type: session.round_type as RoundType, questionIds: (session.question_ids as number[]) ?? [] }],
      rows,
    );
    const overall = configuredRounds.length > 1 ? roundScores.overall : computeOverallScore(rows);

    if (session.status === "completed") {
      return { session_id: session.id, overall_score: Number(session.overall_score ?? overall) };
    }

    await supabase
      .from("sessions")
      .update({ status: "completed", ended_at: new Date().toISOString(), overall_score: overall })
      .eq("id", session.id);

    // Topic-level skill gaps
    const { data: bank } = await supabase
      .from("questions")
      .select("id, topic")
      .in("id", rows.length ? rows.map((r) => r.question_id) : [-1]);
    const topicById = new Map((bank ?? []).map((q) => [q.id, q.topic]));
    const stats = topicAverages(
      rows.map((r) => ({
        topic: topicById.get(r.question_id) ?? "basic",
        technical_score: r.technical_score,
      })),
    );

    const gaps = stats
      .map((s) => ({ ...s, severity: severityFor(s.avgTechnical) }))
      .filter((s): s is typeof s & { severity: "high" | "medium" | "low" } => s.severity !== null);

    if (gaps.length > 0) {
      await supabase.from("skill_gaps").insert(
        gaps.map((g) => ({
          user_id: context.userId,
          session_id: session.id,
          skill_name: `${TOPIC_LABELS[g.topic] ?? g.topic} fundamentals`,
          topic: g.topic,
          severity: g.severity,
          source: "interview",
        })),
      );
      const items = await buildRoadmapItems(supabase, gaps);
      await supabase.from("roadmaps").insert({
        user_id: context.userId,
        session_id: session.id,
        role: session.role,
        items,
      });
    }

    // Performance snapshot
    const { count } = await supabase
      .from("sessions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", context.userId)
      .eq("status", "completed");
    const { data: lastAts } = await supabase
      .from("ats_reports")
      .select("ats_score")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const scored = rows.filter((r) => r.technical_score !== null);
    const avg = (key: "technical_score" | "communication_score" | "completeness_score" | "confidence_score") =>
      scored.length
        ? Math.round((scored.reduce((s, r) => s + (r[key] ?? 0), 0) / scored.length) * 10) / 10
        : null;

    await supabase.from("performance_snapshots").insert({
      user_id: context.userId,
      readiness_score: overall,
      interviews_taken: count ?? 1,
      avg_technical: avg("technical_score"),
      avg_communication: avg("communication_score"),
      avg_completeness: avg("completeness_score"),
      avg_confidence: avg("confidence_score"),
      ats_last_score: lastAts?.ats_score ?? null,
      topics_covered: stats.map((s) => s.topic),
    });

    return { session_id: session.id, overall_score: overall, round_scores: roundScores.rounds };
  });

export const getReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ session_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const supabase = context.supabase;
    const { data: session } = await supabase
      .from("sessions")
      .select("*")
      .eq("id", data.session_id)
      .maybeSingle();
    if (!session) throw new Error("Interview not found");

    const { data: answers } = await supabase
      .from("answers")
      .select("*")
      .eq("session_id", session.id)
      .order("position");
    const rows = answers ?? [];
    const storedRoundIds = (session.round_question_ids as Record<string, number[]>) ?? {};
    const configuredRounds = Object.entries(storedRoundIds).map(([type, questionIds]) => ({
      type: type as RoundType,
      questionIds,
    }));
    const roundScores = scoreInterviewRounds(
      configuredRounds.length
        ? configuredRounds
        : [{ type: session.round_type as RoundType, questionIds: (session.question_ids as number[]) ?? [] }],
      rows,
    );
    const { data: bank } = await supabase
      .from("questions")
      .select("id, text, topic, difficulty, type, language, options, correct_option")
      .in("id", rows.length ? rows.map((r) => r.question_id) : [-1]);
    const byId = new Map((bank ?? []).map((q) => [q.id, q]));

    const { data: gaps } = await supabase
      .from("skill_gaps")
      .select("skill_name, topic, severity")
      .eq("session_id", session.id);
    const { data: roadmap } = await supabase
      .from("roadmaps")
      .select("items")
      .eq("session_id", session.id)
      .maybeSingle();

    return {
      session: {
        id: session.id,
        role: session.role,
        round_type: session.round_type,
        role: session.role,
        status: session.status,
        started_at: session.started_at,
        overall_score: session.overall_score === null ? 0 : Number(session.overall_score),
      },
      question_results: rows.map((r) => ({
        position: r.position,
        round_type: configuredRounds.find((round) => round.questionIds.includes(r.question_id))?.type ?? session.round_type,
        question: byId.get(r.question_id)?.text ?? "",
        topic: byId.get(r.question_id)?.topic ?? "",
        difficulty: byId.get(r.question_id)?.difficulty ?? "",
        type: byId.get(r.question_id)?.type ?? "",
        options: byId.get(r.question_id)?.options ?? [],
        correct_option: byId.get(r.question_id)?.correct_option ?? null,
        selected_option: byId.get(r.question_id)?.type === "mcq" && r.user_text.trim() ? Number(r.user_text) : null,
        answer_correct: r.answer_correct,
        user_text: r.user_text,
        timed_out: r.timed_out,
        time_taken_seconds: r.time_taken_seconds,
        technical: r.technical_score === null ? null : Number(r.technical_score),
        communication: r.communication_score === null ? null : Number(r.communication_score),
        completeness: r.completeness_score === null ? null : Number(r.completeness_score),
        confidence: r.confidence_score === null ? null : Number(r.confidence_score),
        feedback: r.feedback ?? "",
        model_answer:
          configuredRounds.find((round) => round.questionIds.includes(r.question_id))?.type === "case_study" ||
          configuredRounds.find((round) => round.questionIds.includes(r.question_id))?.type === "behavioral"
            ? ""
            : r.model_answer ?? "",
        supplemental_scores: r.supplemental_scores,
      })),
      rounds: roundScores.rounds,
      gaps: gaps ?? [],
      roadmap_preview: ((roadmap?.items as RoadmapItem[] | null) ?? []).slice(0, 5),
    };
  });
