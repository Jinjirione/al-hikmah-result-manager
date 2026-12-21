/* AL-HIKMAH: Supabase data bridge for the existing Result Manager.
   Uses the authenticated user's RLS permissions. No service-role key is used. */
(function () {
  'use strict';
  const client = window.AHIA_SUPABASE;
  if (!client) return;

  let active = null;
  let saveTimer = null;
  let loadToken = 0;
  const idByAdmission = Object.create(null);
  const termCache = Object.create(null);
  const sectionCache = Object.create(null);

  const notify = (message) => {
    if (typeof toast === 'function') toast(message);
    else console.info('[Al-Hikmah]', message);
  };
  const keyParts = (key) => {
    const p = key.split('|');
    return { className: p[0], arm: p[1], termNumber: Number(p[2] || 1) };
  };
  const gradeRemark = (average) => average >= 70 ? ['A','Excellent'] : average >= 60 ? ['B','Very Good'] : average >= 50 ? ['C','Good'] : average >= 40 ? ['D','Pass'] : ['E','Weak'];

  async function getTerm(year, termNumber) {
    const cacheKey = year + '|' + termNumber;
    if (termCache[cacheKey]) return termCache[cacheKey];
    const ses = await client.from('academic_sessions').select('id,name').eq('name', year).maybeSingle();
    if (ses.error) throw ses.error;
    if (!ses.data) throw new Error('Academic session ' + year + ' is not configured in Supabase.');
    const term = await client.from('academic_terms').select('id,session_id,term_number,term_name,resumption_date,is_current').eq('session_id', ses.data.id).eq('term_number', termNumber).maybeSingle();
    if (term.error) throw term.error;
    if (!term.data) throw new Error('The selected term is not configured for ' + year + '.');
    termCache[cacheKey] = { ...term.data, sessionName: ses.data.name };
    return termCache[cacheKey];
  }

  async function getSection(className, arm, termId) {
    const cacheKey = className + '|' + arm + '|' + termId;
    if (sectionCache[cacheKey]) return sectionCache[cacheKey];
    const level = await client.from('class_levels').select('id').eq('name', className).maybeSingle();
    if (level.error) throw level.error;
    if (!level.data) throw new Error('Class ' + className + ' was not found.');
    const sec = await client.from('class_sections').select('id,class_level_id,arm,term_id').eq('class_level_id', level.data.id).eq('arm', arm).eq('term_id', termId).maybeSingle();
    if (sec.error) throw sec.error;
    if (!sec.data) throw new Error('Class section ' + className + ' (' + arm + ') is not set up for this term.');
    sectionCache[cacheKey] = sec.data;
    return sec.data;
  }

  async function loadSection(key) {
    const token = ++loadToken;
    const { className, arm, termNumber } = keyParts(key);
    const term = await getTerm(AY, termNumber);
    const section = await getSection(className, arm, term.id);
    const [subRes, enrolRes] = await Promise.all([
      client.from('class_subjects').select('subject_id,sort_order,subjects(id,name)').eq('section_id', section.id).order('sort_order'),
      client.from('student_enrolments').select('student_id,students!inner(id,admission_number,full_name,gender,date_of_birth)').eq('section_id', section.id).eq('term_id', term.id)
    ]);
    if (subRes.error) throw subRes.error;
    if (enrolRes.error) throw enrolRes.error;
    const subjects = (subRes.data || []).map(x => ({ id: x.subject_id, name: x.subjects && x.subjects.name, sort: x.sort_order })).filter(x => x.name);
    const pupils = (enrolRes.data || []).map(x => {
      const st = Array.isArray(x.students) ? x.students[0] : x.students;
      if (!st) return null;
      idByAdmission[st.admission_number] = st.id;
      return { sid: st.id, n: st.full_name, id: st.admission_number, g: st.gender === 'Male' ? 'M' : st.gender === 'Female' ? 'F' : '', dob: st.date_of_birth || '', s: subjects.map(() => [null,null,null,null]), a: null };
    }).filter(Boolean);
    const studentIds = pupils.map(p => p.sid);
    let scoreRows = [], detailRows = [];
    if (studentIds.length) {
      const [scores, details] = await Promise.all([
        client.from('student_scores').select('student_id,subject_id,ca1,ca2,ca3,exam').eq('term_id', term.id).in('student_id', studentIds),
        client.from('student_report_details').select('student_id,attendance_days,days_open').eq('term_id', term.id).in('student_id', studentIds)
      ]);
      if (scores.error) throw scores.error;
      if (details.error) throw details.error;
      scoreRows = scores.data || [];
      detailRows = details.data || [];
    }
    const subjectIndex = Object.create(null);
    subjects.forEach((s,i) => subjectIndex[s.id] = i);
    const pupilIndex = Object.create(null);
    pupils.forEach(p => pupilIndex[p.sid] = p);
    scoreRows.forEach(row => {
      const p = pupilIndex[row.student_id], i = subjectIndex[row.subject_id];
      if (!p || i === undefined) return;
      p.s[i] = [row.ca1,row.ca2,row.ca3,row.exam];
    });
    const detailByStudent = Object.create(null);
    detailRows.forEach(d => { detailByStudent[d.student_id] = d; });
    pupils.forEach(p => { const d = detailByStudent[p.sid]; p.a = d && d.attendance_days != null ? d.attendance_days : null; });
    if (token !== loadToken) return;
    const cfg = { om: subjects.length * 100, days: (detailRows.find(d => d.days_open != null) || {}).days_open || 110, res: term.resumption_date || '', iso: term.resumption_date || '' };
    DB[key] = { p: pupils, subs: subjects.map(s => s.name), subjectIds: subjects.map(s => s.id), cfg, sectionId: section.id, termId: term.id, termNumber };
    if (typeof __ahiaOriginalUse === 'function') __ahiaOriginalUse(key);
    if (key === cur) render();
    active = { key, section, term, subjects };
    SYNC = 'ok';
    updSync();
  }

  async function persistCurrent() {
    if (!active || active.key !== cur) return;
    const sessionResult = await client.auth.getUser();
    if (sessionResult.error || !sessionResult.data.user) throw new Error('Your login session has expired. Please sign in again.');
    const userId = sessionResult.data.user.id;
    const roleResult = await client.from('profiles').select('role').eq('id', userId).single();
    if (roleResult.error) throw roleResult.error;
    const isAdmin = roleResult.data.role === 'admin';
    const sectionId = active.section.id, termId = active.term.id;
    for (const pupil of S) {
      let studentId = pupil.sid || idByAdmission[pupil.id];
      const alreadyEnrolled = !!studentId;
      if (!studentId) {
        if (!isAdmin) throw new Error('Only the school administrator can add new pupil records. Ask the administrator to add this pupil first.');
        const created = await client.from('students').insert({ admission_number: pupil.id, full_name: pupil.n, gender: pupil.g === 'M' ? 'Male' : pupil.g === 'F' ? 'Female' : null, date_of_birth: pupil.dob || null, section_id: sectionId, active: true }).select('id').single();
        if (created.error) throw created.error;
        studentId = created.data.id;
        pupil.sid = studentId;
        idByAdmission[pupil.id] = studentId;
      } else {
        // Keep the existing pupil's profile fields in sync with the Edit Profile form.
        // Do not change section_id or enrolments here: class placement is managed separately.
        const profileUpdate = await client.from('students').update({
          admission_number: pupil.id,
          full_name: pupil.n,
          gender: pupil.g === 'M' ? 'Male' : pupil.g === 'F' ? 'Female' : null,
          date_of_birth: pupil.dob || null
        }).eq('id', studentId).select('id').single();
        if (profileUpdate.error) throw profileUpdate.error;
        idByAdmission[pupil.id] = studentId;
      }
      if (!alreadyEnrolled) {
        const enrol = await client.from('student_enrolments').insert({ student_id: studentId, section_id: sectionId, term_id: termId });
        if (enrol.error) throw enrol.error;
      }
      const scorePayload = (active.subjects || []).map((subject, i) => {
        const row = pupil.s[i] || [];
        return { student_id: studentId, term_id: termId, subject_id: subject.id, ca1: row[0], ca2: row[1], ca3: row[2], exam: row[3], ca1_max: 20, ca2_max: 20, ca3_max: 20, exam_max: 40, updated_by: userId };
      });
      if (scorePayload.length) {
        const scores = await client.from('student_scores').upsert(scorePayload, { onConflict: 'student_id,term_id,subject_id' });
        if (scores.error) throw scores.error;
      }
      const average = (pupil.s || []).reduce((sum,row) => sum + (row || []).reduce((a,v) => a + (v == null || v === '' ? 0 : Number(v)), 0), 0) / (active.subjects.length || 1);
      const [overallGrade, overallRemark] = gradeRemark(average);
      const existing = await client.from('student_report_details').select('teacher_comment,head_teacher_comment').eq('student_id', studentId).eq('term_id', termId).maybeSingle();
      if (existing.error) throw existing.error;
      const detail = await client.from('student_report_details').upsert({
        student_id: studentId, term_id: termId, attendance_days: pupil.a == null ? null : pupil.a,
        days_open: CFG.days, overall_grade: overallGrade, overall_remark: overallRemark,
        teacher_comment: existing.data ? existing.data.teacher_comment : null,
        head_teacher_comment: existing.data ? existing.data.head_teacher_comment : null,
        updated_by: userId
      }, { onConflict: 'student_id,term_id' });
      if (detail.error) throw detail.error;
    }
    SYNC = 'ok';
    lastSync = Date.now();
    updSync();
  }

  // Remove only this pupil's enrolment in the currently selected class and term.
  // Student profiles and historical scores/reports are intentionally retained.
  window.AHIA_DELETE_PUPIL = async function (pupil) {
    if (!pupil) throw new Error('Pupil record was not found.');
    if (!active || active.key !== cur) throw new Error('The selected class is still loading. Please try again.');
    const studentId = pupil.sid || idByAdmission[pupil.id];
    if (!studentId) throw new Error('This pupil has not finished syncing to Supabase. Wait a moment and try again.');

    const sessionResult = await client.auth.getUser();
    if (sessionResult.error || !sessionResult.data.user) {
      throw new Error('Your login session has expired. Please sign in again.');
    }

    const removed = await client.from('student_enrolments')
      .delete()
      .eq('student_id', studentId)
      .eq('section_id', active.section.id)
      .eq('term_id', active.term.id)
      .select('student_id');
    if (removed.error) throw removed.error;

    // PostgREST may return zero rows when RLS silently prevents the delete.
    // Verify that the enrolment is actually gone before changing the screen.
    const check = await client.from('student_enrolments')
      .select('student_id')
      .eq('student_id', studentId)
      .eq('section_id', active.section.id)
      .eq('term_id', active.term.id)
      .maybeSingle();
    if (check.error) throw check.error;
    if (check.data) {
      throw new Error('Supabase did not delete this enrolment. Check the student_enrolments DELETE policy for your signed-in account.');
    }
  };

  window.AHIA_QUEUE_SAVE = function () {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await persistCurrent();
        notify('Saved to Supabase ✓');
      } catch (error) {
        SYNC = 'err'; updSync();
        notify('Supabase save failed: ' + (error && error.message ? error.message : 'Please try again.'));
      }
    }, 900);
  };

  const __ahiaOriginalUse = use;
  window.AHIA_LOAD_SECTION = function (key) {
    loadSection(key).catch(error => {
      SYNC = 'err'; updSync();
      notify('Could not load this class from Supabase: ' + (error && error.message ? error.message : 'Please check the connection.'));
    });
  };
  use = function (key) {
    __ahiaOriginalUse(key);
    if (window.AHIA_LOAD_SECTION) window.AHIA_LOAD_SECTION(key);
  };

  syncCard = function () {
    return `<div class="card"><b>Supabase connection</b><div class="mu" style="margin-top:6px">${SYNC === 'ok' ? 'Connected. Pupil enrolments, scores and report details are stored in the school database.' : 'Connecting to the school database…'}</div><div class="mu" style="margin-top:6px">Term archives and downloadable backups still use the existing device storage; cloud archive/backup migration is not included yet.</div></div>`;
  };

  (async function start() {
    try {
      SYNC = 'conn'; updSync();
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      if (!sessionData.session) throw new Error('Please sign in again.');
      await loadSection(cur);
    } catch (error) {
      SYNC = 'err'; updSync();
      notify('Supabase setup needs attention: ' + (error && error.message ? error.message : 'Unable to load the class.'));
    }
  })();
})();
