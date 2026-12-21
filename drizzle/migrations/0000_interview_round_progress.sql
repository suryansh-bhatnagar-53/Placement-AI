ALTER TABLE public.sessions ADD COLUMN round_question_ids jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.answers ADD COLUMN supplemental_scores jsonb;
ALTER TABLE public.answers ADD COLUMN answer_correct boolean;