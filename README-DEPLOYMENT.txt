# Al-Hikmah Teacher Management update

## Included
- `manager.html`: existing result manager with the Teacher Management link and teacher class selector filtering.
- `supabase-data.js`: class-wide teacher assignment loading and checks before class load/save.
- `teacher-management.html`: admin-only teacher registration and class/term assignment page.
- `supabase/functions/admin-manage-teacher/index.ts`: secure Edge Function for Auth user creation.
- `supabase/teacher-classwide-permissions.sql`: helper function definition for class-wide assignment semantics.
- `supabase-config.js`: copy your existing public config file into the deployment root unchanged. It is not replaced here.

## Important deployment steps
1. Replace the deployed `manager.html` and `supabase-data.js` with the included files.
2. Add `teacher-management.html` to the same web root. Keep the existing `supabase-config.js` and portal files.
3. Deploy the Edge Function folder as `admin-manage-teacher` using the Supabase CLI. Set the project secrets `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in the Supabase function environment. The service-role key belongs only in Supabase secrets, never in browser files or GitHub source.
4. Run `supabase/teacher-classwide-permissions.sql` in the Supabase SQL Editor.
5. In Teacher Management, create the teacher account and assign a class section for each applicable term. The assignment is stored in `class_teacher_assignments`.
6. Remove any obsolete subject-only assignment if it should no longer apply, but do not delete data without checking it first. `teacher_assignments` does not grant class-wide access under this setup.
7. Test with a separate teacher login: assigned class loads and all subjects save; an unassigned class is blocked; publication controls remain admin-only.

## Database assumptions to verify before production
- `profiles` has `id`, `full_name`, and `role` columns, and `role` accepts `admin` and `teacher`.
- `class_teacher_assignments` has `teacher_id`, `section_id`, `assigned_by` and admin-only INSERT/DELETE/UPDATE policies, plus a teacher-own-row SELECT policy.
- `class_sections` has `id`, `class_level_id`, `arm`, `term_id`; class levels, academic terms and academic sessions use the columns referenced in the app.
- Existing RLS policies on `student_scores` and `student_report_details` use `is_assigned_teacher(section_id, NULL)` for teacher access. Existing admin-only publication policies should remain in place.

The browser checks are for usability only. Supabase RLS remains the security boundary. Do not remove RLS or add an anon/authenticated policy that permits unrestricted score writes.
