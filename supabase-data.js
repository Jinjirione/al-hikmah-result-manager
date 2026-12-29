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
  let currentUserId = null;
  let assignedSectionIds = new Set();
  let teacherClassOptions = [];

  async function loadAccess(userId, role) {
    currentUserId = userId;
    window.AHIA_IS_ADMIN = role === 'admin';
    assignedSectionIds = new Set();
    teacherClassOptions = [];
    window.AHIA_TEACHER_CLASS_OPTIONS = null;
    if (window.AHIA_IS_ADMIN) return;

    const assigned = await client.from('class_teacher_assignments')
      .select('section_id').eq('teacher_id', userId);
    if (assigned.error) throw assigned.error;
    const ids = [...new Set((assigned.data || []).map(x => x.section_id).filter(Boolean))];
    if (!ids.length) throw new Error('No class has been assigned to your teacher account. Please contact the administrator.');
    const sections = await client.from('class_sections')
      .select('id,class_level_id,arm,term_id').in('id', ids);
    if (sections.error) throw sections.error;
    const levelIds = [...new Set((sections.data || []).map(x => x.class_level_id))];
    const termIds = [...new Set((sections.data || []).map(x => x.term_id))];
    const [levels, terms] = await Promise.all([
      client.from('class_levels').select('id,name').in('id', levelIds),
      client.from('academic_terms').select('id,term_number,session_id').in('id', termIds)
    ]);
    if (levels.error) throw levels.error;
    if (terms.error) throw terms.error;
    const sessionIds = [...new Set((terms.data || []).map(x => x.session_id))];
    const sessions = await client.from('academic_sessions').select('id,name').in('id', sessionIds);
    if (sessions.error) throw sessions.error;
    const levelById = Object.fromEntries((levels.data || []).map(x => [x.id, x.name]));
    const termById = Object.fromEntries((terms.data || []).map(x => [x.id, x]));
    const sessionById = Object.fromEntries((sessions.data || []).map(x => [x.id, x.name]));
    teacherClassOptions = (sections.data || []).map(section => {
      const term = termById[section.term_id];
      return { sectionId: section.id, className: levelById[section.class_level_id], arm: section.arm,
        termNumber: term && term.term_number, academicYear: term && sessionById[term.session_id] };
    }).filter(x => x.className && x.termNumber && x.academicYear);
    assignedSectionIds = new Set(teacherClassOptions.map(x => x.sectionId));
    window.AHIA_TEACHER_CLASS_OPTIONS = teacherClassOptions;
    const matching = teacherClassOptions.find(x => x.academicYear === AY);
    const chosen = matching || teacherClassOptions[0];
    if (!chosen) throw new Error('Your class assignment could not be matched to an academic term. Ask the administrator to check the assignment.');
    if (chosen.academicYear !== AY) AY = chosen.academicYear;
    cur = chosen.className + '|' + chosen.arm + (Number(chosen.termNumber) > 1 ? '|' + chosen.termNumber : '');
  }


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
    window.AHIA_SELECTED_PUPILS = Object.create(null);
    const token = ++loadToken;
    const { className, arm, termNumber } = keyParts(key);
    const term = await getTerm(AY, termNumber);
    const section = await getSection(className, arm, term.id);
    if (!window.AHIA_IS_ADMIN && !assignedSectionIds.has(section.id)) {
      throw new Error('Access denied. Your account is not assigned to ' + className + ' (' + arm + ').');
    }
    const [subRes, enrolRes] = await Promise.all([
      client.from('class_subjects').select('subject_id,sort_order,subjects(id,name)').eq('section_id', section.id).order('sort_order'),
      client.from('student_enrolments').select('student_id,students!inner(id,admission_number,full_name,gender,photo_path,date_of_birth)').eq('section_id', section.id).eq('term_id', term.id)
    ]);
    if (subRes.error) throw subRes.error;
    if (enrolRes.error) throw enrolRes.error;
    const subjects = (subRes.data || []).map(x => ({ id: x.subject_id, name: x.subjects && x.subjects.name, sort: x.sort_order })).filter(x => x.name);
    // Preserve locally cached photos while refreshing the academic records from Supabase.
    const localPhotoByStudent = Object.create(null);
    const localPhotoByAdmission = Object.create(null);
    const cachedPupils = DB[key] && Array.isArray(DB[key].p) ? DB[key].p : [];
    cachedPupils.forEach(p => { if (p && p.img) { if (p.sid) localPhotoByStudent[p.sid] = p.img; if (p.id) localPhotoByAdmission[p.id] = p.img; } });
    let hasLocalPhotosToSync = false;
    const pupils = (enrolRes.data || []).map(x => {
      const st = Array.isArray(x.students) ? x.students[0] : x.students;
      if (!st) return null;
      idByAdmission[st.admission_number] = st.id;
      const savedPhoto = localPhotoByStudent[st.id] || localPhotoByAdmission[st.admission_number] || '';
      if (!st.photo_path && /^data:image\//i.test(savedPhoto)) hasLocalPhotosToSync = true;
      return { sid: st.id, n: st.full_name, id: st.admission_number, g: st.gender === 'Male' ? 'M' : st.gender === 'Female' ? 'F' : '', img: savedPhoto, photo_path: st.photo_path || '', dob: st.date_of_birth || '', s: subjects.map(() => [null,null,null,null]), a: null }; 
    }).filter(Boolean);
    await Promise.all(pupils.filter(p => p.photo_path).map(async p => {
      const signed = await client.storage.from('pupil-photos').createSignedUrl(p.photo_path, 3600);
      if (signed.error) throw signed.error;
      p.img = signed.data.signedUrl;
    }));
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
      // Keep database NULLs as genuinely blank values; numeric zero remains zero.
      p.s[i] = [row.ca1 ?? null, row.ca2 ?? null, row.ca3 ?? null, row.exam ?? null];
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
    if (typeof getPublicationStatus === 'function') { try { await getPublicationStatus(); } catch (e) { publicationStatus = null; } }
    if (window.AHIA_IS_ADMIN) { try { await getPupilPublicationStatus(); } catch (e) { console.warn('[Al-Hikmah] Individual publication status:', e.message); } }
    if (key === cur && typeof render === 'function') render();
    // Migrate any photos recovered from this device's local cache into cloud storage.
    if (hasLocalPhotosToSync && window.AHIA_QUEUE_SAVE) window.AHIA_QUEUE_SAVE();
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
    window.AHIA_IS_ADMIN = isAdmin;
    const sectionId = active.section.id, termId = active.term.id;
    if (!isAdmin && !assignedSectionIds.has(sectionId)) throw new Error('You are not assigned to this class.');
    for (const pupil of S) {
      let studentId = pupil.sid || idByAdmission[pupil.id];
      const alreadyEnrolled = !!studentId;
      if (!studentId) {
        if (!isAdmin && !assignedSectionIds.has(sectionId)) throw new Error('You can only add pupils to a class assigned to you.');
        // Allocate a permanent admission number from the registration-year
        // counter. The database RPC makes allocation safe across classes/users.
        const registrationYear = new Date().getFullYear();
        const admissionResult = await client.rpc('next_admission_number', {
          p_registration_year: registrationYear
        });
        if (admissionResult.error) throw admissionResult.error;
        const admissionNumber = admissionResult.data;
        if (typeof admissionNumber !== 'string' || !/^AIA\/CON\/\d{2}\/\d{3,}$/.test(admissionNumber)) {
          throw new Error('The admission-number generator returned an invalid number.');
        }
        pupil.id = admissionNumber;

        const created = await client.from('students').insert({
          admission_number: admissionNumber, full_name: pupil.n,
          gender: pupil.g === 'M' ? 'Male' : pupil.g === 'F' ? 'Female' : null,
          date_of_birth: pupil.dob || null, section_id: sectionId, active: true
        }).select('id').single();
        if (created.error) throw created.error;
        studentId = created.data.id;
        pupil.sid = studentId;
        idByAdmission[pupil.id] = studentId;
      }
      if (!alreadyEnrolled) {
        const enrol = await client.from('student_enrolments').insert({ student_id: studentId, section_id: sectionId, term_id: termId });
        if (enrol.error) throw enrol.error;
      } else {
        const profileUpdate = await client.from('students').update({
          admission_number: pupil.id, full_name: pupil.n,
          gender: pupil.g === 'M' ? 'Male' : pupil.g === 'F' ? 'Female' : null,
          date_of_birth: pupil.dob || null
        }).eq('id', studentId);
        if (profileUpdate.error) throw profileUpdate.error;
      }
      // Upload newly captured/local photos to Supabase Storage and save their permanent URL.
      if (pupil.img && /^data:image\//i.test(pupil.img)) {
        const photoBlob = await (await fetch(pupil.img)).blob();
        const photoPath = studentId + '.jpg';
        const photoUpload = await client.storage.from('pupil-photos').upload(photoPath, photoBlob, { contentType: 'image/jpeg', upsert: true });
        if (photoUpload.error) throw photoUpload.error;
        const photoSigned = await client.storage.from('pupil-photos').createSignedUrl(photoPath, 3600);
        if (photoSigned.error) throw photoSigned.error;
        const photoUpdate = await client.from('students').update({ photo_path: photoPath }).eq('id', studentId);
        if (photoUpdate.error) throw photoUpdate.error;
        pupil.photo_path = photoPath;
        pupil.img = photoSigned.data.signedUrl;
      } else if (pupil.photo_path && !pupil.img) {
        const clearPhoto = await client.from('students').update({ photo_path: null }).eq('id', studentId);
        if (clearPhoto.error) throw clearPhoto.error;
        pupil.photo_path = '';
      }
      const scorePayload = (active.subjects || []).map((subject, i) => {
        const row = pupil.s[i] || [];
        const nullableScore = value => value == null || value === '' ? null : Number(value);
        return {
          student_id: studentId, term_id: termId, subject_id: subject.id,
          ca1: nullableScore(row[0]), ca2: nullableScore(row[1]),
          ca3: nullableScore(row[2]), exam: nullableScore(row[3]),
          ca1_max: 20, ca2_max: 20, ca3_max: 20, exam_max: 40,
          updated_by: userId
        };
      });
      if (scorePayload.length) {
        const scores = await client.from('student_scores').upsert(scorePayload, { onConflict: 'student_id,term_id,subject_id' });
        if (scores.error) throw scores.error;
      }
      // Match the report manager: a subject counts only when all four score
      // fields have been entered. A genuine 0 is entered; null/blank is not.
      const completedSubjectTotals = (pupil.s || []).map(row => {
        const scores = (row || []).slice(0, 4);
        if (scores.length < 4 || scores.some(value => value == null || value === '')) return null;
        return scores.reduce((sum, value) => sum + Number(value), 0);
      }).filter(total => total !== null);
      const average = completedSubjectTotals.length
        ? completedSubjectTotals.reduce((sum, total) => sum + total, 0) / completedSubjectTotals.length
        : null;
      const [overallGrade, overallRemark] = average === null ? [null, null] : gradeRemark(average);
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

  window.AHIA_REMOVE_PUPIL_FROM_CLASS = async function (pupil) {
    if (!pupil || !pupil.sid || !active || active.key !== cur) throw new Error('Pupil or selected class is not ready.');
    if (window.AHIA_IS_ADMIN) throw new Error('Use the administrator removal workflow for this action.');
    if (!assignedSectionIds.has(active.section.id)) throw new Error('You are not assigned to this class.');
    const result = await client.from('student_enrolments').delete()
      .eq('student_id', pupil.sid).eq('section_id', active.section.id).eq('term_id', active.term.id);
    if (result.error) throw result.error;
    return true;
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


  // Manual publication controls for the currently selected class and term.
  let publicationStatus = null;
  let publicationBusy = false;
  let pupilPublicationBusy = false;
  let pupilPublicationStatus = Object.create(null);
  window.AHIA_PUPIL_PUBLICATION_STATUS = pupilPublicationStatus;
  window.AHIA_SELECTED_PUPILS = window.AHIA_SELECTED_PUPILS || Object.create(null);

  async function getPupilPublicationStatus() {
    if (!active || active.key !== cur) throw new Error('Wait for the selected class to finish loading.');
    if (!window.AHIA_IS_ADMIN) { pupilPublicationStatus = Object.create(null); window.AHIA_PUPIL_PUBLICATION_STATUS = pupilPublicationStatus; return pupilPublicationStatus; }
    const result = await client.from('student_result_publications')
      .select('student_id,published')
      .eq('section_id', active.section.id)
      .eq('term_id', active.term.id);
    if (result.error) throw result.error;
    pupilPublicationStatus = Object.create(null);
    (result.data || []).forEach(row => { pupilPublicationStatus[row.student_id] = row.published; });
    window.AHIA_PUPIL_PUBLICATION_STATUS = pupilPublicationStatus;
    return pupilPublicationStatus;
  }

  window.AHIA_SELECT_PUPIL = function (index, checked) {
    const pupil = S[index];
    if (!pupil || !pupil.sid) return;
    if (checked) window.AHIA_SELECTED_PUPILS[pupil.sid] = true;
    else delete window.AHIA_SELECTED_PUPILS[pupil.sid];
  };

  window.AHIA_BULK_SET_PUPIL_PUBLICATION = async function (publish) {
    const message = document.getElementById('ahiaPupilPubMessage');
    if (pupilPublicationBusy) return;
    if (!window.AHIA_IS_ADMIN) { if (message) message.textContent = 'Only an administrator can change pupil publication.'; return; }
    const selected = Object.keys(window.AHIA_SELECTED_PUPILS).filter(id => window.AHIA_SELECTED_PUPILS[id]);
    if (!selected.length) { if (message) message.textContent = 'Select at least one pupil first.'; return; }
    const label = publish ? 'publish' : 'unpublish';
    if (!confirm('Are you sure you want to ' + label + ' results for ' + selected.length + ' selected pupil(s)?')) return;
    pupilPublicationBusy = true;
    try {
      await persistCurrent();
      const userResult = await client.auth.getUser();
      if (userResult.error || !userResult.data.user) throw new Error('Your login session has expired. Please sign in again.');
      const now = new Date().toISOString();
      const rows = selected.map(studentId => ({
        student_id: studentId,
        term_id: active.term.id,
        section_id: active.section.id,
        published: !!publish,
        published_by: userResult.data.user.id,
        published_at: now,
        updated_at: now
      }));
      const result = await client.from('student_result_publications').upsert(rows, { onConflict: 'student_id,term_id' });
      if (result.error) throw result.error;
      await getPupilPublicationStatus();
      selected.forEach(id => delete window.AHIA_SELECTED_PUPILS[id]);
      if (message) message.textContent = 'Successfully ' + (publish ? 'published' : 'unpublished') + ' results for ' + selected.length + ' pupil(s).';
      if (typeof render === 'function') render();
    } catch (error) {
      if (message) message.textContent = 'Pupil publication failed: ' + (error.message || 'Please try again.');
    } finally { pupilPublicationBusy = false; }
  };
  async function getPublicationStatus() {
    if (!active || active.key !== cur) throw new Error('Wait for the selected class to finish loading.');
    // Existing database schema: one publication record per section.
    // The academic term is already determined by class_sections.term_id.
    const result = await client.from('result_publications')
      .select('section_id,published,published_at,updated_at')
      .eq('section_id', active.section.id).maybeSingle();
    if (result.error) throw result.error;
    publicationStatus = result.data || { published: false };
    return publicationStatus;
  }
  window.AHIA_PUBLICATION_CARD = function () {
    const label = publicationStatus && publicationStatus.published ? 'Published' : 'Not published';
    const color = publicationStatus && publicationStatus.published ? 'var(--ok)' : 'var(--bad)';
    return `<div class="card"><b>Parent result publication</b><div class="mu">${cn()[0]} (${cn()[1]}) · ${TT[trm()-1]} · ${AY} SESSION</div><div style="font-weight:700;color:${color}" id="ahiaPubStatus">${label}</div><div class="mu">Saving scores does not publish them. Only an administrator can make this class and term visible to parents.</div>${window.AHIA_IS_ADMIN ? `<button class="btn" id="ahiaPubToggle" onclick="AHIA_TOGGLE_PUBLICATION()">${publicationStatus && publicationStatus.published ? 'Unpublish results' : 'Publish results'}</button>` : '<div class="mu">Publication controls are available to administrators only.</div>'}<button class="btn alt" onclick="AHIA_REFRESH_PUBLICATION()">Refresh status</button><div class="mu" id="ahiaPubMessage" role="status" style="margin-top:4px"></div></div>`;
  };
  window.AHIA_IS_ADMIN = false;
  window.AHIA_REFRESH_PUBLICATION = async function () {
    const msg = document.getElementById('ahiaPubMessage');
    try { await getPublicationStatus(); if (typeof render === 'function') render(); }
    catch (error) { if (msg) msg.textContent = error.message || 'Could not refresh publication status.'; }
  };
  window.AHIA_TOGGLE_PUBLICATION = async function () {
    const msg = document.getElementById('ahiaPubMessage');
    const button = document.getElementById('ahiaPubToggle');
    if (publicationBusy) return;
    if (!window.AHIA_IS_ADMIN) { if (msg) msg.textContent = 'Only an administrator can publish results.'; return; }
    const publish = !(publicationStatus && publicationStatus.published);
    const action = publish ? 'publish' : 'unpublish';
    if (!confirm('Are you sure you want to ' + action + ' results for ' + active.key + ', ' + AY + '?')) return;
    publicationBusy = true; if (button) { button.disabled = true; button.textContent = 'Please wait…'; }
    try {
      // Flush current scores before publication so parents never see an older saved version.
      await persistCurrent();
      // Match the existing table: section_id + published (no term_id column).
      const existingPublication = await client.from('result_publications')
        .select('section_id')
        .eq('section_id', active.section.id)
        .maybeSingle();
      if (existingPublication.error) throw existingPublication.error;

      const result = existingPublication.data
        ? await client.from('result_publications')
            .update({ published: publish })
            .eq('section_id', active.section.id)
        : await client.from('result_publications')
            .insert({ section_id: active.section.id, published: publish });
      if (result.error) throw result.error;
      await getPublicationStatus();
      if (msg) msg.textContent = publish ? 'Results published successfully.' : 'Results unpublished. Parents can no longer view them.';
      if (typeof render === 'function') render();
    } catch (error) { if (msg) msg.textContent = 'Publication failed: ' + (error.message || 'Please try again.'); }
    finally { publicationBusy = false; if (button) button.disabled = false; }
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
      const profile = await client.from('profiles').select('role').eq('id', sessionData.session.user.id).single();
      if (profile.error || !profile.data || !['admin','teacher'].includes(profile.data.role)) throw new Error('Your account does not have a permitted staff role.');
      await loadAccess(sessionData.session.user.id, profile.data.role);
      await loadSection(cur);
      try { await getPublicationStatus(); } catch (statusError) { console.warn('[Al-Hikmah] Publication status:', statusError.message); }
      if (window.AHIA_IS_ADMIN) { try { await getPupilPublicationStatus(); } catch (statusError) { console.warn('[Al-Hikmah] Individual publication status:', statusError.message); } }
      if (typeof render === 'function') render();
    } catch (error) {
      SYNC = 'err'; updSync();
      notify('Supabase setup needs attention: ' + (error && error.message ? error.message : 'Unable to load the class.'));
    }
  })();
})();
