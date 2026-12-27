-- Al-Hikmah: class-wide teacher permission helper.
-- A row in class_teacher_assignments grants access to the whole assigned section.
-- Rows in teacher_assignments (subject-specific legacy table) do not grant class-wide access.
CREATE OR REPLACE FUNCTION public.is_assigned_teacher(
  p_section_id uuid,
  p_subject_id uuid DEFAULT NULL::uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.class_teacher_assignments AS cta
    WHERE cta.teacher_id = (SELECT auth.uid())
      AND cta.section_id = p_section_id
  );
$function$;

-- Keep the existing admin-only assignment management and teacher-own-row read policies.
-- Existing student_scores and student_report_details teacher write policies should call
-- is_assigned_teacher(enrolment.section_id, NULL), which now means class-wide access.
