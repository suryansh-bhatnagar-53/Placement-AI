import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clock3, Lightbulb, UsersRound } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { useI18n } from "@/i18n/I18nProvider";
import {
  abortInterview,
  finishInterview,
  getSessionState,
  submitAnswer,
} from "@/lib/interview.functions";

export const Route = createFileRoute("/interview/session/$id")({
  head: () => ({
    meta: [
      { title: "Mock interview in progress — PlacementAI" },
      { name: "description", content: "Answer each timed interview question and get AI scoring." },
      { property: "og:title", content: "Mock interview in progress — PlacementAI" },
      {
        property: "og:description",
        content: "Answer each timed interview question and get AI scoring.",
      },
    ],
  }),
  component: () => (
    <AppShell>
      <SessionPage />
    </AppShell>
  ),
});

function formatClock(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const ROUND_TITLES: Record<string, string> = {
  coding: "Coding",
  writing: "Writing",
  case_study: "Case Study",
  behavioral: "Behavioral",
  domain_quiz: "Domain Quiz",
};

function roundTitle(type: string, t: (key: string) => string) {
  const keys: Record<string, string> = {
    coding: "interview.round.coding",
    writing: "interview.round.writing",
    case_study: "interview.round.case",
    behavioral: "interview.round.behavioral",
    domain_quiz: "interview.round.quiz",
  };
  return keys[type] ? t(keys[type]!) : ROUND_TITLES[type] ?? type.replaceAll("_", " ");
}

function caseTitle(text: string) {
  return text.split(/[.!?]/, 1)[0]?.slice(0, 100) ?? "Case Study Scenario";
}

function caseDescription(text: string) {
  return text;
}

function SessionPage() {
  const { t } = useI18n();
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const loadState = useServerFn(getSessionState);
  const send = useServerFn(submitAnswer);
  const finish = useServerFn(finishInterview);
  const abort = useServerFn(abortInterview);

  const { data, isLoading, error } = useQuery({
    queryKey: ["session", id],
    queryFn: () => loadState({ data: { session_id: id } }),
    retry: false,
  });

  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState("");
  const [remaining, setRemaining] = useState(120);
  const [busy, setBusy] = useState(false);
  const [transition, setTransition] = useState(false);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [quizCorrect, setQuizCorrect] = useState(0);
  const [quizSummary, setQuizSummary] = useState<{ correct: number; total: number } | null>(null);
  const startedAt = useRef(Date.now());
  const submittingRef = useRef(false);
  const answerRef = useRef(answer);
  const selectedOptionRef = useRef(selectedOption);
  answerRef.current = answer;
  selectedOptionRef.current = selectedOption;

  const questions = data?.questions ?? [];
  const current = questions[index];
  const total = questions.length;
  const rounds = data?.rounds ?? [];
  const currentRoundIndex = current?.round_index ?? 0;
  const currentRound = rounds[currentRoundIndex];
  const isQuiz = current?.round_type === "domain_quiz";
  const isCaseStudy = current?.round_type === "case_study";
  const isBehavioral = current?.round_type === "behavioral";

  useEffect(() => {
    if (!data) return;
    const answered = data.answered ?? [];
    const next = answered.length > 0 ? Math.max(...answered.map((item) => item.position)) + 1 : 0;
    setIndex(Math.min(next, Math.max(0, (data.questions?.length ?? 1) - 1)));
  }, [data]);

  useEffect(() => {
    setAnswer("");
    setSelectedOption(null);
    setRemaining(current?.round_type === "domain_quiz" ? 30 : current?.round_type === "case_study" ? 180 : 120);
    startedAt.current = Date.now();
  }, [index, current?.round_type]);

  const handleSubmit = useCallback(
    async (timedOut: boolean, text: string, choice: number | null = selectedOption) => {
      if (submittingRef.current) return;
      if (!timedOut && ((!isQuiz && text.trim().length === 0) || (isQuiz && choice === null))) {
        toast.error(t("interview.answerRequired"));
        return;
      }
      submittingRef.current = true;
      setBusy(true);
      try {
        const timeTaken = Math.min(
          3600,
          Math.round((Date.now() - startedAt.current) / 1000),
        );
        const result = await send({
          data: {
            session_id: id,
            position: index,
            answer: isQuiz ? (choice === null ? "" : String(choice)) : text,
            time_taken_seconds: timeTaken,
            timed_out: timedOut,
          },
        });
        if (isQuiz && result.answer_correct) setQuizCorrect((count) => count + 1);
        if (result.is_last) {
          if (isQuiz) setQuizSummary({ correct: quizCorrect + (result.answer_correct ? 1 : 0), total: currentRound?.question_ids.length ?? 10 });
          await finish({ data: { session_id: id } });
          navigate({ to: "/interview/report/$id", params: { id } });
          return;
        }
        if (result.is_round_last) {
          if (isQuiz) {
            const correct = quizCorrect + (result.answer_correct ? 1 : 0);
            setQuizSummary({ correct, total: currentRound?.question_ids.length ?? 10 });
          toast.success(t("interview.quiz.completeToast", { correct, total: currentRound?.question_ids.length ?? 10 }));
          }
          setTransition(true);
          return;
        }
        toast.success(t("interview.answerRecorded"));
        setIndex((i) => i + 1);
      } catch (err) {
      toast.error(err instanceof Error ? err.message : t("interview.submitError"));
      } finally {
        submittingRef.current = false;
        setBusy(false);
      }
    },
    [currentRound, finish, id, index, isQuiz, navigate, quizCorrect, selectedOption, send, t],
  );

  useEffect(() => {
    if (!current || busy || transition) return;
    if (remaining <= 0) {
      void handleSubmit(true, answerRef.current, selectedOptionRef.current);
      return;
    }
    const timer = setTimeout(() => setRemaining((r) => r - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining, current, busy, transition, handleSubmit]);

  useEffect(() => {
    if (!transition || !data || !current) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setTimeout(() => {
      setTransition(false);
      setIndex((position) => position + 1);
    }, 3000);
    return () => clearTimeout(timer);
  }, [transition, data, current]);

  if (isLoading) return <p className="text-muted-foreground">Loading interview…</p>;
  if (error || !data) return <p className="text-destructive">This interview could not be loaded.</p>;
  if (data.session.status !== "in_progress") {
    return (
      <div>
        <p className="text-muted-foreground">{t("interview.closed")}</p>
        <button
          onClick={() => navigate({ to: "/interview/report/$id", params: { id } })}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
        >
          {t("interview.viewReport")}
        </button>
      </div>
    );
  }
  if (transition && currentRound) {
    const nextRound = rounds[currentRoundIndex + 1];
    return (
      <div className="mx-auto max-w-3xl rounded-xl border border-border bg-card p-8 text-center">
        <div className="mx-auto mb-4 inline-flex rounded-full bg-primary/10 p-4 text-primary"><Check size={30} aria-hidden="true" /></div>
        <p className="text-sm font-medium uppercase tracking-wide text-primary">{t("interview.transition.complete", { number: currentRoundIndex + 1 })}</p>
        <h1 className="mt-3 text-2xl font-semibold">{quizSummary ? t("interview.quiz.summary", { correct: quizSummary.correct, total: quizSummary.total }) : t("interview.transition.saved")}</h1>
        {nextRound ? <p className="mt-3 text-muted-foreground">{t("interview.transition.getReady", { number: currentRoundIndex + 2, round: roundTitle(nextRound.type, t) })}</p> : null}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button type="button" onClick={() => { setTransition(false); setQuizSummary(null); setIndex((position) => position + 1); }} className="inline-flex items-center gap-2 rounded-md bg-primary px-5 py-2.5 font-medium text-primary-foreground">{t("interview.transition.nextRound")} <ArrowRight size={16} aria-hidden="true" /></button>
        </div>
        {nextRound && !(typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) ? <p className="mt-4 text-xs text-muted-foreground">{t("interview.transition.autoAdvance")}</p> : null}
      </div>
    );
  }
  if (!current) return <p className="text-muted-foreground">No questions in this session.</p>;

  const isCoding = current.type === "coding";
  const lowTime = remaining <= 20;
  const options = Array.isArray(current.options) ? current.options.filter((option): option is string => typeof option === "string") : [];
  const currentRoundQuestionIndex = currentRound?.question_ids.indexOf(current.id) ?? -1;

  return (
    <div>
      <nav aria-label="Interview round progress" className="mb-6 rounded-lg border border-border bg-card px-4 py-3">
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {rounds.map((round, roundIndex) => {
            const completed = roundIndex < currentRoundIndex;
            const active = roundIndex === currentRoundIndex;
            return <li key={round.type} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
              <span className={`grid size-7 shrink-0 place-items-center rounded-full border text-xs ${completed ? "border-primary bg-primary text-primary-foreground" : active ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>{completed ? <Check size={14} aria-hidden="true" /> : roundIndex + 1}</span>
              <span className={`text-xs ${active ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{roundTitle(round.type, t)}</span>
            </li>;
          })}
        </ol>
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
        <span className="text-sm text-muted-foreground">
          {roundTitle(current.round_type, t)} · {t("interview.questionProgress", { current: currentRoundQuestionIndex + 1, total: currentRound?.question_ids.length ?? total })}
        </span>
        <span
          className={`font-mono text-2xl tabular-nums ${lowTime ? "text-destructive" : "text-primary"}`}
          aria-live="polite"
        >
          {formatClock(Math.max(0, remaining))}
        </span>
        <button
          onClick={async () => {
            if (!window.confirm("End this interview? It will not be scored.")) return;
            await abort({ data: { session_id: id } });
            navigate({ to: "/dashboard" });
          }}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-destructive"
        >
          End Interview
        </button>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className={`rounded-lg border border-border bg-card p-5 ${isCaseStudy ? "bg-secondary/30" : ""}`}>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 uppercase tracking-wide text-muted-foreground">
              {isCaseStudy ? <BriefcaseBusiness size={14} aria-hidden="true" /> : isBehavioral ? <UsersRound size={14} aria-hidden="true" /> : isQuiz ? <Lightbulb size={14} aria-hidden="true" /> : null}
              {roundTitle(current.round_type, t)}
            </span>
            <span className="rounded-full bg-secondary px-2.5 py-1 uppercase tracking-wide text-muted-foreground">
              {current.difficulty}
            </span>
            {current.language !== "none" ? (
              <span className="rounded-full bg-secondary px-2.5 py-1 uppercase tracking-wide text-accent">
                {current.language}
              </span>
            ) : null}
          </div>
          {isCaseStudy ? <h1 className="mt-4 text-xl font-semibold">{caseTitle(current.text)}</h1> : null}
          <p className="mt-4 text-base leading-relaxed">{isCaseStudy ? caseDescription(current.text) : current.text}</p>
          {isCaseStudy ? <p className="mt-4 text-sm text-muted-foreground">{t("interview.caseStudy.hint")}</p> : null}
          {isQuiz ? <p className="mt-4 text-sm text-muted-foreground">{t("interview.quiz.hint")}</p> : null}
        </section>

        <section>
          {isQuiz ? <fieldset>
            <legend className="mb-3 text-sm text-muted-foreground">{t("interview.quiz.choose")}</legend>
            <div className="grid gap-3">
              {options.map((option, optionIndex) => <button key={`${optionIndex}-${option}`} type="button" aria-pressed={selectedOption === optionIndex} onClick={() => setSelectedOption(optionIndex)} className={`flex items-start gap-3 rounded-lg border p-4 text-left transition-colors ${selectedOption === optionIndex ? "border-primary bg-secondary" : "border-border bg-card hover:border-primary/60"}`}>
                <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border text-xs font-semibold">{String.fromCharCode(65 + optionIndex)}</span><span>{option}</span>
              </button>)}
            </div>
          </fieldset> : <>
          <label className="mb-1.5 block text-sm text-muted-foreground" htmlFor="answer">{isBehavioral ? t("interview.yourStory") : t("interview.yourAnswer")}</label>
          <textarea
            id="answer"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            rows={isCaseStudy ? 9 : isBehavioral ? 7 : 14}
            className={`input resize-y ${isCoding ? "mono" : ""}`}
            placeholder={isCoding ? t("interview.placeholder.coding") : isCaseStudy ? t("interview.placeholder.case") : isBehavioral ? t("interview.placeholder.behavioral") : t("interview.placeholder.writing")}
          />
          {isCaseStudy || isBehavioral ? <p className="mt-2 text-right text-xs text-muted-foreground">{t("interview.wordCount", { current: answer.trim() ? answer.trim().split(/\s+/).length : 0, range: isCaseStudy ? "150–300" : "100–200" })}</p> : null}
          </>}
          <button
            onClick={() => handleSubmit(false, answer)}
            disabled={busy || (isQuiz && selectedOption === null)}
            className="mt-4 w-full rounded-md bg-primary px-4 py-2.5 font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? t("interview.saving") : isQuiz ? t("interview.quiz.confirm") : index + 1 === total ? t("interview.submitFinish") : t("interview.submit")}
          </button>
        </section>
      </div>
    </div>
  );
}
