import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BarChart3, BriefcaseBusiness, Cloud, Code2, Database, LineChart, type LucideIcon } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { getProfile } from "@/lib/profile.functions";
import { startInterview } from "@/lib/interview.functions";
import { supabase } from "@/integrations/supabase/client";
import { useI18n } from "@/i18n/I18nProvider";
import type { Role, RoundType } from "@/lib/interview.server";

export const Route = createFileRoute("/interview/setup")({
  head: () => ({
    meta: [
      { title: "Start a mock interview — PlacementAI" },
      {
        name: "description",
        content: "Choose your role, languages and round type, then start a timed AI mock interview.",
      },
      { property: "og:title", content: "Start a mock interview — PlacementAI" },
      {
        property: "og:description",
        content: "Choose your role, languages and round type, then start a timed AI mock interview.",
      },
    ],
  }),
  component: () => (
    <AppShell>
      <Setup />
    </AppShell>
  ),
});

const ROLE_ICONS: Record<Role, LucideIcon> = {
  SE: Code2,
  ML: BarChart3,
  DA: LineChart,
  PM: BriefcaseBusiness,
  BA: Database,
  CE: Cloud,
};

const LANGUAGES = [
  { value: "C", label: "C" },
  { value: "CPP", label: "C++" },
  { value: "PYTHON", label: "Python" },
  { value: "JAVA", label: "Java" },
] as const;

const ROUND_DETAILS: Record<RoundType, { titleKey: string; bodyKey: string }> = {
  coding: { titleKey: "interview.round.coding", bodyKey: "interview.round.coding.body" },
  writing: { titleKey: "interview.round.writing", bodyKey: "interview.round.writing.body" },
  case_study: { titleKey: "interview.round.case", bodyKey: "interview.round.case.body" },
  behavioral: { titleKey: "interview.round.behavioral", bodyKey: "interview.round.behavioral.body" },
  domain_quiz: { titleKey: "interview.round.quiz", bodyKey: "interview.round.quiz.body" },
};

const EXPECTED_COUNTS: Record<RoundType, number> = {
  coding: 5,
  writing: 6,
  case_study: 3,
  behavioral: 5,
  domain_quiz: 10,
};

type InterviewRole = {
  role: Role;
  title: string;
  description: string;
  uses_code: boolean;
  rounds: RoundType[];
  sort_order: number;
};

function Setup() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const loadProfile = useServerFn(getProfile);
  const start = useServerFn(startInterview);
  const { data: profile } = useQuery({ queryKey: ["profile"], queryFn: () => loadProfile() });
  const { data: roles = [], isLoading: rolesLoading } = useQuery({
    queryKey: ["interview-role-config"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("interview_role_config")
        .select("role, title, description, uses_code, rounds, sort_order")
        .order("sort_order");
      if (error) throw error;
      return (data ?? []).flatMap((item) => {
        const validRole = ["SE", "ML", "DA", "PM", "BA", "CE"].includes(item.role);
        const validRounds = Array.isArray(item.rounds)
          ? item.rounds.filter((round): round is RoundType =>
              ["coding", "writing", "case_study", "behavioral", "domain_quiz"].includes(String(round)),
            )
          : [];
        return validRole
          ? [{
              role: item.role as Role,
              title: item.title,
              description: item.description,
              uses_code: item.uses_code,
              rounds: validRounds,
              sort_order: item.sort_order,
            }]
          : [];
      });
    },
  });

  const [role, setRole] = useState<Role>("SE");
  const [languages, setLanguages] = useState<string[]>(["PYTHON"]);
  const [busy, setBusy] = useState(false);
  const selectedRole = roles.find((option) => option.role === role);

  useEffect(() => {
    if (!profile) return;
    if (["SE", "ML", "DA", "PM", "BA", "CE"].includes(profile.target_role ?? "")) {
      const selected = profile.target_role as Role;
      setRole(selected);
      setLanguages(["DA", "PM", "BA"].includes(selected) ? "none" : "PYTHON"]);
    }
    const stored = profile.preferred_languages as string[] | null;
    if (stored && stored.length > 0 && !["DA", "PM", "BA"].includes(profile.target_role ?? "")) setLanguages(stored);
  }, [profile]);

  async function begin() {
    if (!selectedRole || languages.length === 0) {
      toast.error(t("interview.pickRoleLanguage"));
      return;
    }
    setBusy(true);
    try {
      const result = await start({
        data: {
          role,
          languages: languages as Array<"C" | "CPP" | "PYTHON" | "JAVA" | "none">,
        },
      });
      navigate({ to: "/interview/session/$id", params: { id: result.session_id } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not start the interview");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-semibold">{t("interview.setup.title")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {t("interview.setup.subtitle")}
      </p>

      <Section title={t("interview.setup.chooseRole")}>
        {rolesLoading ? <p className="text-sm text-muted-foreground">{t("interview.setup.loadingRoles")}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {roles.map((option) => {
            const Icon = ROLE_ICONS[option.role];
            return (
            <button
              key={option.role}
              type="button"
              onClick={() => {
                setRole(option.role);
                setLanguages(option.uses_code ? ["PYTHON"] : ["none"]);
              }}
              aria-pressed={role === option.role}
              className={`rounded-lg border p-4 text-left transition-colors ${
                role === option.role
                  ? "border-primary bg-secondary"
                  : "border-border bg-card hover:border-muted-foreground"
              }`}
            >
              <span className="mb-3 inline-flex rounded-lg bg-primary/10 p-2 text-primary"><Icon size={20} aria-hidden="true" /></span>
              <p className="font-medium">{option.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">{option.description}</p>
            </button>
            );
          })}
        </div>
      </Section>

      <Section title={t("interview.setup.chooseLanguage")}>
        {selectedRole && !selectedRole.uses_code ? (
          <div className="rounded-lg border border-border bg-card p-4">
            <p className="font-medium">{t("interview.setup.plainLanguage")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("interview.setup.noCoding")}</p>
          </div>
        ) : null}
        {selectedRole?.uses_code ? <p className="mb-3 text-sm text-muted-foreground">{t("interview.setup.codeLanguageHint")}</p> : null}
        <div className="flex flex-wrap gap-2">
          {(selectedRole?.uses_code ? LANGUAGES : [{ value: "none", label: t("interview.setup.plainLanguage") }]).map((lang) => (
            <button
              key={lang.value}
              type="button"
              onClick={() =>
                setLanguages((prev) =>
                  prev.includes(lang.value)
                    ? prev.filter((l) => l !== lang.value)
                    : [...prev, lang.value],
                )
              }
              className={`rounded-full border px-4 py-1.5 text-sm transition-colors ${
                languages.includes(lang.value)
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {lang.label}
            </button>
          ))}
        </div>
      </Section>

      <Section title={t("interview.setup.roundPreview")}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(selectedRole?.rounds ?? []).map((round, index) => {
            const detail = ROUND_DETAILS[round];
            return (
              <article key={round} className="rounded-lg border border-border bg-card p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{t("interview.setup.roundNumber", { number: index + 1 })}</p>
                <h3 className="mt-2 font-medium">{t(detail.titleKey)}</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t(detail.bodyKey)}</p>
                <p className="mt-3 text-xs text-muted-foreground">{t("interview.setup.questionCount", { count: EXPECTED_COUNTS[round] })}</p>
              </article>
            );
          })}
        </div>
        {selectedRole ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {t("interview.setup.summary", {
              rounds: selectedRole.rounds.length,
              questions: selectedRole.rounds.reduce((sum, round) => sum + EXPECTED_COUNTS[round], 0),
                minutes: Math.round(selectedRole.rounds.reduce((sum, round) => sum + EXPECTED_COUNTS[round] * ({ coding: 120, writing: 120, case_study: 180, behavioral: 120, domain_quiz: 30 }[round]), 0) / 60),
            })}
          </p>
        ) : null}
      </Section>

      <button
        onClick={begin}
        disabled={busy || rolesLoading || !selectedRole}
        className="mt-10 rounded-md bg-primary px-6 py-2.5 font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {busy ? t("interview.setup.preparing") : t("interview.setup.start")}
      </button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}
