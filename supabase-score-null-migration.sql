-- Al-Hikmah Result Manager: distinguish blank score fields from genuine zeroes.
-- Run once in Supabase Dashboard > SQL Editor.
--
-- Older app versions may have stored default 0 in all four score fields for
-- untouched subjects. Make the columns nullable first, then convert only those
-- all-zero rows to NULL. Rows with any non-zero score retain their zeroes.

alter table public.student_scores
  alter column ca1 drop not null,
  alter column ca2 drop not null,
  alter column ca3 drop not null,
  alter column exam drop not null;

update public.student_scores
set ca1 = null, ca2 = null, ca3 = null, exam = null
where coalesce(ca1, 0) = 0
  and coalesce(ca2, 0) = 0
  and coalesce(ca3, 0) = 0
  and coalesce(exam, 0) = 0;

-- Prevent database defaults from turning omitted/blank values back into zero.
alter table public.student_scores
  alter column ca1 drop default,
  alter column ca2 drop default,
  alter column ca3 drop default,
  alter column exam drop default;
