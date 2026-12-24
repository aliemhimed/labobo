/* Netlify Function: admin dashboard data
   GET  /api/admin                                (Authorization: Bearer <token>)
     -> one snapshot of everything the Overview tab shows
   GET  /api/admin?view=me         -> { admin: true|false } for any signed-in
                                      user (drives the profile-menu link)
   GET  /api/admin?view=users      -> every student with activity totals
   GET  /api/admin?view=users_csv  -> the same, as a CSV download (logged)
   GET  /api/admin?user=<id>       -> one student's full insights
   GET  /api/admin?view=questions  -> open reports grouped by question, each
                                      with the question itself and how often
                                      each option is picked; the questions
                                      most students get wrong
   GET  /api/admin?view=announcements -> banners, newest first
   GET  /api/admin?view=reviews    -> student reviews, waiting ones first
   GET  /api/admin?view=log        -> what admins did, newest first
   GET  /api/admin?view=teachers   -> Labobo Live teachers
   POST /api/admin   body: { action: 'grant_teacher', email, subjects } / { action: 'revoke_teacher', id }
   POST /api/admin   body: { action: 'set_teacher_subjects', id, subjects: [bank tables] }
   GET  /api/admin?view=shared_questions -> teachers' questions waiting to join the bank
   GET  /api/admin?view=bank_topics&table= -> that bank's lectures (raw topic values), in order
   POST /api/admin   body: { action: 'approve_shared', id, table, topic } -> copied into the bank
   POST /api/admin   body: { action: 'reject_shared', id }
   POST /api/admin   body: { action: 'resolve_reports', ids: [..] }
   POST /api/admin   body: { action: 'reopen_reports', ids: [..] }
     -> marks question reports dealt with (or not) — kept, not deleted
   POST /api/admin   body: { action: 'delete_user', id }
     -> permanently deletes a student's account and all their data
   POST /api/admin   body: { action: 'grant_pass', id, expires_at, note }
     -> gives a student full access until expires_at (replaces an earlier pass)
   POST /api/admin   body: { action: 'revoke_pass', id }
   GET  /api/admin?view=payments   -> uploaded receipts, waiting ones first,
                                      each with a one-hour link to the file
   POST /api/admin   body: { action: 'approve_payment', id, expires_at }
     -> switches the student's pass on and closes the request
   POST /api/admin   body: { action: 'reject_payment', id, note }
     -> closes it; the student sees the note and can send another receipt
   POST /api/admin   body: { action: 'create_announcement', message, tone, semester, ends_at }
   POST /api/admin   body: { action: 'end_announcement', id }
   POST /api/admin   body: { action: 'set_review_status', id, status }
     -> 'approved' shows a review on the home page, 'hidden' takes it off

   Every GET takes `tz` (the admin's IANA time zone, e.g. Africa/Tripoli):
   days in charts, "today" and streaks follow it. Missing or unknown -> UTC.

   The counting happens in the database (admin_overview, admin_users,
   admin_user_stats — see supabase/migrations), so totals aren't capped by
   how many rows a function can download. Every change an admin makes is
   written to admin_log.

   Only signed-in users whose confirmed email is listed in the ADMIN_EMAILS
   environment variable get in (see _lib/common#isAdmin); everyone else gets
   a 403 that reveals nothing. Reads use the service key, so no table needs
   an admin policy. */

const { SUPA_URL, dbHeaders, json, fail, parseBody, verifyUser, isAdmin, getWeekStart } = require('./_lib/common');

// Every question-bank table, grouped by app subject. Keep in sync with
// `sources` in src/lib/subjects.js.
const BANKS = [
  { subject: 'GCT I', semester: '1', tables: ['gct_biochemistry', 'gct_genetics', 'gct_molecular_biology', 'gct_histology'] },
  { subject: 'Medical Chemistry', semester: '1', tables: ['medical_chemistry'] },
  { subject: 'Medical Physics', semester: '1', tables: ['medical_physics'] },
  { subject: 'Clinical & Professional Skills', semester: '1', tables: ['clinical_skills'] },
  { subject: 'Body Systems', semester: '1', tables: ['bs_anatomy', 'bs_physiology', 'bs_imaging'] },
  { subject: 'Medicine & Art', semester: '1', tables: ['medicine_art'] },
  { subject: 'GCT II', semester: '2', tables: ['gct2_biochemistry', 'gct2_genetics', 'gct2_molecular_biology', 'gct2_histology'] },
  { subject: 'Body Systems II', semester: '2', tables: ['bs2_anatomy', 'bs2_physiology', 'bs2_imaging'] },
  { subject: 'Clinical & Professional Skills II', semester: '2', tables: ['clinical_skills_2'] },
  { subject: 'Scientific Reasoning', semester: '2', tables: ['scientific_reasoning'] },
  { subject: 'History of Medicine', semester: '1 & 2', tables: ['history_of_medicine'] },
  { subject: 'GCT III', semester: '3', tables: ['gct3_biochemistry', 'gct3_immunology', 'gct3_biophysics', 'gct3_histology'] },
  { subject: 'Body Systems III', semester: '3', tables: ['bs3_anatomy', 'bs3_physiology', 'bs3_imaging'] },
  { subject: 'Clinical & Professional Skills III', semester: '3', tables: ['clinical_skills_3'] },
  { subject: 'GCT IV', semester: '4', tables: ['gct4_immunology', 'gct4_microbiology'] },
  { subject: 'Body Systems IV', semester: '4', tables: ['bs4_anatomy', 'bs4_physiology', 'bs4_imaging'] },
  { subject: 'Clinical & Professional Skills IV', semester: '4', tables: ['clinical_skills_4'] },
];

const BANK_TABLES = new Set(BANKS.flatMap((b) => b.tables));
const TABLE_SUBJECT = new Map(BANKS.flatMap((b) => b.tables.map((t) => [t, b.subject])));

// The part of a subject each table holds, for study stats ("GCT I · Genetics").
const TABLE_PART = {
  gct_biochemistry: 'Biochemistry', gct_genetics: 'Genetics', gct_molecular_biology: 'Molecular Biology', gct_histology: 'Histology',
  gct2_biochemistry: 'Biochemistry', gct2_genetics: 'Genetics', gct2_molecular_biology: 'Molecular Biology', gct2_histology: 'Histology',
  bs_anatomy: 'Anatomy', bs_physiology: 'Physiology', bs_imaging: 'Imaging',
  bs2_anatomy: 'Anatomy', bs2_physiology: 'Physiology', bs2_imaging: 'Imaging',
  gct3_biochemistry: 'Biochemistry', gct3_immunology: 'Immunology', gct3_biophysics: 'Biophysics', gct3_histology: 'Histology',
  bs3_anatomy: 'Anatomy', bs3_physiology: 'Physiology', bs3_imaging: 'Imaging',
  gct4_immunology: 'Immunology', gct4_microbiology: 'Microbiology',
  bs4_anatomy: 'Anatomy', bs4_physiology: 'Physiology', bs4_imaging: 'Imaging',
};
/** "Body Systems · Anatomy" for bs_anatomy; the subject alone for one-table subjects. */
const bankLabel = (table) => {
  const subject = TABLE_SUBJECT.get(table);
  if (!subject) return table;
  return TABLE_PART[table] ? `${subject} · ${TABLE_PART[table]}` : subject;
};
const withLabel = (list) => (list || []).map((x) => ({ ...x, label: bankLabel(x.bank) }));

const UUID = /^[0-9a-f-]{36}$/i;

const rest = (path, init = {}) =>
  fetch(`${SUPA_URL}/rest/v1${path}`, {
    ...init,
    headers: { ...dbHeaders(), 'Content-Type': 'application/json', ...(init.headers || {}) },
  });

async function rows(path) {
  const res = await rest(path);
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

/** Exact row count; `filter` is extra query string, e.g. '&resolved_at=is.null'. */
async function count(table, filter = '') {
  const res = await rest(`/${table}?select=*${filter}`, { headers: { Prefer: 'count=exact', Range: '0-0' } });
  if (!res.ok) throw new Error(`count ${table} -> ${res.status}`);
  const n = parseInt((res.headers.get('content-range') || '').split('/')[1], 10);
  return Number.isFinite(n) ? n : 0;
}

async function rpc(fn, args) {
  const res = await rest(`/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  if (!res.ok) throw new Error(`${fn} -> ${res.status} ${await res.text()}`);
  return res.json();
}

/* An IANA zone name both Node and Postgres understand, or UTC. Postgres
   rejects a zone it doesn't know, so a call that fails on the zone is
   retried in UTC rather than blanking the dashboard. */
function zone(tz) {
  if (typeof tz !== 'string' || !/^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/.test(tz) || tz.length > 64) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
async function rpcInZone(fn, args) {
  try {
    return await rpc(fn, args);
  } catch (e) {
    if (args.p_tz !== 'UTC' && /time zone/i.test(String(e.message))) return rpc(fn, { ...args, p_tz: 'UTC' });
    throw e;
  }
}

const tally = (list, keyOf) => {
  const m = new Map();
  for (const x of list) m.set(keyOf(x), (m.get(keyOf(x)) || 0) + 1);
  return [...m].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n);
};

const round1 = (n) => Math.round(n * 10) / 10;

/* Record something an admin did. Never fails the action itself. */
async function logAction(caller, action, target, details = {}) {
  try {
    const res = await rest('/admin_log', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ admin_email: caller.email, action, target: target == null ? null : String(target), details }),
    });
    if (!res.ok) console.error('[admin] log', res.status, await res.text());
  } catch (e) {
    console.error('[admin] log', e);
  }
}

/* ── Overview ─────────────────────────────────────────────────────── */

async function snapshot(tz) {
  const weekStart = getWeekStart();

  // Each section fails on its own so one broken table doesn't blank the page.
  const safe = async (fn) => {
    try { return { ok: true, data: await fn() }; } catch (e) { console.error('[admin]', e); return { ok: false, error: String(e.message || e) }; }
  };

  const t0 = Date.now();
  const [overview, study, recentUsers, recentSessions, reports, openReports, board, banks, limits, extras] = await Promise.all([
    safe(() => rpcInZone('admin_overview', { p_tz: tz })),
    safe(() => rpcInZone('admin_study_overview', { p_tz: tz })),
    safe(() => rows('/profiles?select=id,username,email,semester,created_at&order=created_at.desc&limit=15')),
    safe(() => rows('/sessions?select=subject,mode,score,total,pct,created_at&order=created_at.desc&limit=15')),
    safe(() => rows('/question_reports?resolved_at=is.null&select=reason,created_at&order=created_at.desc&limit=1000')),
    safe(() => count('question_reports', '&resolved_at=is.null')),
    safe(() => rows(`/leaderboard_entries?week_start=eq.${weekStart}&select=handle,subject,score_pct,total_questions,time_seconds,completed_at&order=score_pct.desc,time_seconds.asc&limit=500`)),
    safe(() => Promise.all(BANKS.map(async (b) => ({
      ...b,
      counts: await Promise.all(b.tables.map(async (t) => ({ table: t, n: await count(t) }))),
    })))),
    safe(async () => ({
      total: await count('rate_limit_hits'),
      last_hour: await count('rate_limit_hits', `&created_at=gte.${new Date(Date.now() - 3600000).toISOString()}`),
    })),
    safe(async () => ({ leaderboard: await count('leaderboard_entries') })),
  ]);
  const dbMs = Date.now() - t0;

  const out = { generated_at: new Date().toISOString(), week_start: weekStart, tz, errors: {} };

  if (overview.ok) {
    const o = overview.data;
    out.today = o.today;
    out.users = { ...o.students, recent: recentUsers.ok ? recentUsers.data : [] };
    out.sessions = { ...o.sessions, recent: recentSessions.ok ? recentSessions.data : [] };
    out.visits = o.visits;
    out.retention = o.retention;
  } else {
    for (const k of ['users', 'sessions', 'visits', 'retention']) out.errors[k] = overview.error;
  }

  if (study.ok) {
    out.study = { ...study.data, by_bank: withLabel(study.data.by_bank), top_topics: withLabel(study.data.top_topics) };
  } else out.errors.study = study.error;

  if (reports.ok) {
    const now = Date.now();
    out.reports = {
      open: openReports.ok ? openReports.data : reports.data.length,
      last_7d: reports.data.filter((r) => now - new Date(r.created_at) < 7 * 86400000).length,
      by_reason: tally(reports.data, (r) => r.reason),
    };
  } else out.errors.reports = reports.error;

  if (board.ok) {
    const bySubject = new Map();
    for (const e of board.data) {
      const arr = bySubject.get(e.subject) || [];
      arr.push(e);
      bySubject.set(e.subject, arr);
    }
    out.leaderboard = {
      entries: board.data.length,
      boards: [...bySubject].map(([subject, list]) => ({ subject, entries: list.length, top: list.slice(0, 3) })),
    };
  } else out.errors.leaderboard = board.error;

  if (banks.ok) {
    out.banks = banks.data.map((b) => ({
      subject: b.subject,
      semester: b.semester,
      total: b.counts.reduce((a, c) => a + c.n, 0),
      tables: b.counts,
    }));
  } else out.errors.banks = banks.error;

  const sem = (k) => out.users?.by_semester.find((s) => s.key === k)?.n ?? 0;
  out.counters = {
    students: out.users?.total ?? null,
    semester_1: sem('1'),
    semester_2: sem('2'),
    semester_3: sem('3'),
    semester_4: sem('4'),
    no_semester: out.users?.no_semester ?? null,
    signups_7d: out.users?.last_7d ?? null,
    visitors_today: out.visits?.today ?? null,
    visitors_7d: out.visits?.unique_7d ?? null,
    visits_today: out.visits?.today_hits ?? null,
    visits_30d: out.visits?.hits_30d ?? null,
    visitor_days_all: out.visits?.all_time ?? null,
    quizzes_all: out.sessions?.all_time ?? null,
    quizzes_30d: out.sessions?.last_30d ?? null,
    quizzes_7d: out.sessions?.last_7d ?? null,
    quizzes_24h: out.sessions?.last_24h ?? null,
    questions_answered_30d: out.sessions?.questions_answered ?? null,
    studied_today: out.study?.answered_today ?? null,
    studied_7d: out.study?.answered_7d ?? null,
    studied_30d: out.study?.answered_30d ?? null,
    studying_students_7d: out.study?.students_7d ?? null,
    active_7d: out.retention?.active_7d ?? null,
    returning_7d: out.retention?.returning_7d ?? null,
    new_7d: out.retention?.new_7d ?? null,
    quiet: out.retention?.quiet_count ?? null,
    lapsed: out.retention?.lapsed_count ?? null,
    reports_open: out.reports?.open ?? null,
    reports_7d: out.reports?.last_7d ?? null,
    leaderboard_week: out.leaderboard?.entries ?? null,
    leaderboard_all: extras.ok ? extras.data.leaderboard : null,
    questions_in_banks: out.banks ? out.banks.reduce((a, b) => a + b.total, 0) : null,
    subjects_stocked: out.banks ? out.banks.filter((b) => b.total > 0).length : null,
    subjects_empty: out.banks ? out.banks.filter((b) => b.total === 0).length : null,
    rate_limit_hits_hour: limits.ok ? limits.data.last_hour : null,
  };

  out.system = {
    db_ms: dbMs,
    rate_limits: limits.ok ? limits.data : null,
    failing: Object.keys(out.errors),
  };
  return out;
}

/* ── Questions: reports and answer stats ──────────────────────────── */

const MIN_ATTEMPTS = 5; // fewer answers than this says nothing yet
const LIST_MAX = 25;
const ID_CHUNK = 150;   // ids per `id=in.(…)` request, keeps URLs short

/** Bank rows for "<table>:<id>" question ids, as Map(id -> { table,
    subject, row }). Unknown tables are skipped; a question deleted from its
    bank is simply absent. */
async function bankRows(ids, cols) {
  const byTable = new Map();
  for (const id of new Set(ids)) {
    const [table, rowId] = String(id).split(':');
    if (!BANK_TABLES.has(table) || !/^\d+$/.test(rowId || '')) continue;
    if (!byTable.has(table)) byTable.set(table, []);
    byTable.get(table).push(rowId);
  }
  const out = new Map();
  await Promise.all([...byTable].flatMap(([table, list]) => {
    const chunks = [];
    for (let i = 0; i < list.length; i += ID_CHUNK) chunks.push(list.slice(i, i + ID_CHUNK));
    return chunks.map(async (chunk) => {
      for (const row of await rows(`/${table}?id=in.(${chunk.join(',')})&select=${cols}`)) {
        out.set(`${table}:${row.id}`, { table, subject: TABLE_SUBJECT.get(table), row });
      }
    });
  }));
  return out;
}

/* Correct share and the most-picked wrong option, scored against the
   current answer key. */
function scoreStats(s, answer) {
  const picks = s.picks || {};
  const correct = Number(picks[String(answer)] || 0);
  let top = null;
  for (const [k, n] of Object.entries(picks)) {
    if (k === 'blank' || k === String(answer)) continue;
    if (!top || Number(n) > top.n) top = { option: Number(k), n: Number(n) };
  }
  return {
    attempts: s.attempts,
    correct,
    picks,
    correct_pct: s.attempts ? round1((100 * correct) / s.attempts) : null,
    top_wrong: top ? { ...top, pct: round1((100 * top.n) / s.attempts) } : null,
    // More students chose one particular wrong option than the keyed one:
    // often a sign the key itself is wrong.
    suspect: !!top && s.attempts >= MIN_ATTEMPTS && top.n > correct,
  };
}

async function questionsView() {
  const safe = async (fn) => {
    try { return { ok: true, data: await fn() }; } catch (e) { console.error('[admin]', e); return { ok: false, error: String(e.message || e) }; }
  };
  const [open, resolved, stats, tracked] = await Promise.all([
    safe(() => rows('/question_reports?resolved_at=is.null&select=id,question_id,question_text,subject,topic,reason,note,created_at,device_id&order=created_at.desc&limit=500')),
    safe(() => rows('/question_reports?resolved_at=not.is.null&select=id,question_id,question_text,subject,reason,resolved_at,resolved_by&order=resolved_at.desc&limit=40')),
    safe(() => rows(`/question_stats?attempts=gte.${MIN_ATTEMPTS}&select=question_id,attempts,picks&order=attempts.desc&limit=2000`)),
    safe(() => count('question_stats')),
  ]);
  const errors = {};

  // 1. Score every well-answered question against its current key.
  let scored = [];
  if (stats.ok) {
    try {
      const keys = await bankRows(stats.data.map((s) => s.question_id), 'id,answer');
      scored = stats.data
        .filter((s) => keys.has(s.question_id))
        .map((s) => ({ question_id: s.question_id, ...scoreStats(s, keys.get(s.question_id).row.answer) }));
    } catch (e) { errors.stats = String(e.message || e); }
  } else errors.stats = stats.error;
  const statsById = new Map(scored.map((s) => [s.question_id, s]));

  // Suspects: biggest lead of a wrong option over the keyed one first.
  const lead = (s) => s.top_wrong.n - s.correct;
  const suspects = scored.filter((s) => s.suspect)
    .sort((a, b) => lead(b) - lead(a) || a.correct_pct - b.correct_pct)
    .slice(0, LIST_MAX);
  const hardest = scored.filter((s) => !s.suspect)
    .sort((a, b) => a.correct_pct - b.correct_pct || b.attempts - a.attempts)
    .slice(0, LIST_MAX);

  // 2. Open reports, one group per question (old reports without an id are
  //    grouped by their text).
  const groups = new Map();
  if (open.ok) {
    for (const r of open.data) {
      const key = r.question_id || `text:${r.question_text}`;
      const g = groups.get(key) || { key, question_id: r.question_id, question_text: r.question_text, subject: r.subject, topic: r.topic, reports: [], last_at: r.created_at };
      g.reports.push({ id: r.id, reason: r.reason, note: r.note, created_at: r.created_at, user_id: r.device_id });
      groups.set(key, g);
    }
  } else errors.reports = open.error;

  // 3. The full question for everything about to be shown.
  const wanted = [...suspects, ...hardest].map((s) => s.question_id)
    .concat([...groups.values()].map((g) => g.question_id).filter(Boolean));
  let full = new Map();
  try {
    full = await bankRows(wanted, 'id,topic,q,options,answer,explanation,image,images');
  } catch (e) { errors.questions = String(e.message || e); }
  const question = (id) => {
    const hit = id && full.get(id);
    return hit ? { id, table: hit.table, subject: hit.subject, row: hit.row } : null;
  };
  const withQuestion = (s) => ({ ...s, question: question(s.question_id) });

  const reportGroups = [...groups.values()]
    .map((g) => ({
      ...g,
      question: question(g.question_id),
      stats: statsById.get(g.question_id) || null,
      reasons: tally(g.reports, (r) => r.reason),
    }))
    // Most-reported first, then most recent.
    .sort((a, b) => b.reports.length - a.reports.length || String(b.last_at).localeCompare(String(a.last_at)));

  if (!resolved.ok) errors.resolved = resolved.error;
  return {
    min_attempts: MIN_ATTEMPTS,
    reports: open.ok ? { open: open.data.length, groups: reportGroups } : null,
    resolved: resolved.ok ? resolved.data : null,
    stats: {
      tracked: tracked.ok ? tracked.data : null,
      scored: scored.length,
      suspect_count: scored.filter((s) => s.suspect).length,
      suspects: suspects.map(withQuestion),
      hardest: hardest.map(withQuestion),
    },
    errors,
  };
}

async function setReportsResolved(ids, caller, resolved) {
  const list = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  if (!list.length || list.length > 500) return fail(400, 'Invalid ids');
  const res = await rest(`/question_reports?id=in.(${list.join(',')})&select=id,question_id,question_text`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(resolved
      ? { resolved_at: new Date().toISOString(), resolved_by: caller.email }
      : { resolved_at: null, resolved_by: null }),
  });
  if (!res.ok) return fail(502, 'Could not update the reports', `${res.status} ${await res.text()}`);
  const changed = (await res.json().catch(() => null)) || [];
  if (changed.length) {
    await logAction(caller, resolved ? 'resolve_reports' : 'reopen_reports', changed[0].question_id || null, {
      ids: changed.map((r) => r.id),
      question: String(changed[0].question_text || '').slice(0, 200),
    });
  }
  return json(200, { ok: true });
}

/* ── Students ─────────────────────────────────────────────────────── */

/* Summarises an account's `user_devices` rows without sending network hashes. */
function summarizeDeviceNetwork(rows) {
  const other1 = rows.find((r) => r.slot === 'other');
  const other2 = rows.find((r) => r.slot === 'other_2');
  const sameRouter = other1?.net_hash && other2?.net_hash ? other1.net_hash === other2.net_hash : null;
  const splitHits = rows.reduce((sum, r) => sum + (r.split_hits || 0), 0);
  const lastSplitAt = rows.reduce((max, r) => (!r.last_split_at ? max : !max || r.last_split_at > max ? r.last_split_at : max), null);
  return { same_router: sameRouter, split_hits: splitHits, last_split_at: lastSplitAt };
}

/* Each student with `pass_until`, `trial_until` (a free trial still running)
   and device-sharing signals. A failed lookup leaves the list usable. */
async function usersView() {
  const nowIso = encodeURIComponent(new Date().toISOString());
  const [users, passes, trials, allDevices] = await Promise.all([
    rpc('admin_users', {}),
    rows(`/subscriptions?expires_at=gt.${nowIso}&select=user_id,expires_at`)
      .catch((e) => { console.error('[admin] passes', e); return []; }),
    rows(`/trials?expires_at=gt.${nowIso}&select=user_id,expires_at`)
      .catch((e) => { console.error('[admin] trials', e); return []; }),
    rows('/user_devices?select=user_id,slot,net_hash,split_hits,last_split_at')
      .catch((e) => { console.error('[admin] devices', e); return []; }),
  ]);
  const until = new Map(passes.map((p) => [p.user_id, p.expires_at]));
  const trialUntil = new Map(trials.filter((t) => t.user_id).map((t) => [t.user_id, t.expires_at]));
  const byUser = new Map();
  for (const d of allDevices) {
    if (!byUser.has(d.user_id)) byUser.set(d.user_id, []);
    byUser.get(d.user_id).push(d);
  }
  return {
    users: users.map((u) => {
      const devs = byUser.get(u.id) || [];
      const net = summarizeDeviceNetwork(devs);
      return {
        ...u,
        pass_until: until.get(u.id) ?? null,
        trial_until: trialUntil.get(u.id) ?? null,
        devices_used: devs.length,
        split_hits: net.split_hits,
        same_router: net.same_router,
      };
    }),
  };
}

/* Spreadsheet-safe CSV: quoted where needed, and a cell that starts like a
   formula (= + - @) is prefixed so Excel won't run it. */
function csv(table) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return table.map((row) => row.map(cell).join(',')).join('\r\n');
}

async function usersCsv(caller) {
  const users = await rpc('admin_users', {});
  const head = ['Name', 'Email', 'Semester', 'Sign-in', 'Email confirmed', 'Joined', 'Last sign-in', 'Quizzes', 'Questions answered',
    'Average %', 'Best %', 'Last quiz', 'Top subject', 'Visit days', 'Visits', 'Last visit',
    'Studied (questions)', 'Study days', 'Last studied'];
  const body = users.map((u) => [u.username, u.email, u.semester, u.provider, u.confirmed ? 'yes' : 'no', u.created_at, u.last_sign_in_at,
    u.quizzes, u.questions, u.avg_pct, u.best_pct, u.last_quiz_at, u.top_subject, u.visit_days, u.visits, u.last_visit_day,
    u.study_answered ?? 0, u.study_days ?? 0, u.last_study_at ?? null]);
  await logAction(caller, 'export_students', null, { rows: users.length });
  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="labobo-students-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    },
    // BOM so Excel reads the file as UTF-8 (Arabic names, accents).
    body: '﻿' + csv([head, ...body]),
  };
}

/* What one student studied (study mode and flashcards), with coverage: the
   share of each bank's questions they've studied at least once. Its own
   failure doesn't take the rest of the page down. */
async function studyDetail(id, tz) {
  try {
    const s = await rpcInZone('admin_user_study', { p_user: id, p_tz: tz });
    const banks = await Promise.all((s.by_bank || []).map(async (b) => {
      const total = BANK_TABLES.has(b.bank) ? await count(b.bank).catch(() => null) : null;
      return { ...b, label: bankLabel(b.bank), total, coverage_pct: total ? round1(Math.min(100, (b.seen / total) * 100)) : null };
    }));
    return { ...s, by_bank: banks, by_topic: withLabel(s.by_topic) };
  } catch (e) {
    console.error('[admin] study detail', e);
    return { error: String(e.message || e) };
  }
}

async function userDetail(id, tz) {
  const q = encodeURIComponent(id);
  const [profile, pass, trial, stats, board, reports, auth, devices] = await Promise.all([
    rows(`/profiles?id=eq.${q}&select=id,username,email,semester,created_at`),
    rows(`/subscriptions?user_id=eq.${q}&select=expires_at,granted_at,granted_by,note`),
    rows(`/trials?user_id=eq.${q}&select=email,started_at,expires_at`),
    rpcInZone('admin_user_stats', { p_user: id, p_tz: tz }),
    rows(`/leaderboard_entries?device_id=eq.${q}&select=handle,subject,score_pct,time_seconds,week_start,completed_at&order=week_start.desc&limit=100`),
    rows(`/question_reports?device_id=eq.${q}&select=id,reason,subject,note,created_at,resolved_at&order=created_at.desc&limit=100`),
    fetch(`${SUPA_URL}/auth/v1/admin/users/${q}`, { headers: dbHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    rows(`/user_devices?user_id=eq.${q}&select=slot,label,first_seen,last_seen,switched_at,net_hash,split_hits,last_split_at&order=slot`).catch(() => []),
  ]);
  if (!profile[0]) return null;

  return {
    study: await studyDetail(id, tz),
    profile: {
      ...profile[0],
      is_admin: isAdmin({ email: profile[0].email, emailConfirmed: true }),
      provider: auth?.app_metadata?.provider ?? null,
      last_sign_in_at: auth?.last_sign_in_at ?? null,
      confirmed: auth ? !!auth.email_confirmed_at : null,
    },
    // `live` says whether it still gives access; an expired pass stays listed.
    plan: {
      pass: pass[0] ? { ...pass[0], live: new Date(pass[0].expires_at) > new Date() } : null,
      trial: trial[0] ? { ...trial[0], live: new Date(trial[0].expires_at) > new Date() } : null,
      // The phone and two tablets/computers the pass is held to (_lib/devices.js).
      devices: devices.map(({ net_hash: _nh, ...d }) => d),
      device_network: summarizeDeviceNetwork(devices),
    },
    totals: { ...stats.totals, reports: reports.length, leaderboard_entries: board.length },
    by_subject: stats.by_subject,
    by_mode: stats.by_mode,
    activity_by_day: stats.activity_by_day,
    visits_by_day: stats.visits_by_day,
    trend: stats.trend,
    recent: stats.recent,
    leaderboard: board,
    reports,
  };
}

/* Permanently removes a student: the Supabase Auth account first (profiles
   cascades from it), then their rows in the tables keyed by user id, which
   have no foreign key. Admins can't be deleted here, so nobody can lock the
   dashboard by removing themselves or a co-admin. The log keeps who it was. */
async function deleteUser(id, caller) {
  if (!UUID.test(id || '')) return fail(400, 'Invalid user id');
  if (id === caller.id) return fail(400, "You can't delete your own account");

  const [profile] = await rows(`/profiles?id=eq.${encodeURIComponent(id)}&select=username,email,semester,created_at`);
  if (profile && isAdmin({ email: profile.email, emailConfirmed: true })) {
    return fail(400, "Admin accounts can't be deleted here");
  }
  const quizzes = await count('sessions', `&device_id=eq.${encodeURIComponent(id)}`).catch(() => null);
  // Their payment rows go with the account (foreign key); the receipt files
  // are in storage and have to be removed by name, so note the names first.
  const receipts = await rows(`/payment_requests?user_id=eq.${encodeURIComponent(id)}&select=receipt_path`).catch(() => []);

  const res = await fetch(`${SUPA_URL}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers: dbHeaders() });
  if (!res.ok && res.status !== 404) return fail(502, 'Could not delete the account', `auth delete ${res.status} ${await res.text()}`);

  if (receipts.length) {
    await fetch(`${SUPA_URL}/storage/v1/object/receipts`, {
      method: 'DELETE',
      headers: { ...dbHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: receipts.map((r) => r.receipt_path) }),
    }).catch((e) => console.error('[admin] receipt cleanup', e));
  }

  const failed = [];
  for (const [table, column] of [
    ['sessions', 'device_id'], ['leaderboard_entries', 'device_id'], ['question_reports', 'device_id'],
    ['daily_visits', 'user_id'], ['rate_limit_hits', 'user_id'], ['user_progress', 'user_id'],
    ['study_activity', 'user_id'], ['study_seen', 'user_id'], ['profiles', 'id'],
  ]) {
    const r = await rest(`/${table}?${column}=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    if (!r.ok) { failed.push(table); console.error('[admin] cleanup', table, r.status, await r.text()); }
  }
  await logAction(caller, 'delete_user', id, {
    username: profile?.username ?? null, email: profile?.email ?? null, semester: profile?.semester ?? null,
    joined: profile?.created_at ?? null, quizzes, cleanup_failed: failed,
  });
  return json(200, { ok: true, cleanup_failed: failed });
}

/* ── Passes ───────────────────────────────────────────────────────── */

/* A pass is what a student pays for: full access until a date. Granting one
   replaces any earlier pass for that student, so the same action renews or
   corrects it. Payments happen outside the site (Instagram, email), so this
   is the record of who has paid. */
async function grantPass(body, caller) {
  if (!UUID.test(body.id || '')) return fail(400, 'Invalid user id');
  const expires = new Date(body.expires_at);
  if (isNaN(expires) || expires <= new Date()) return fail(400, 'The end date must be in the future');
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : null;

  const [profile] = await rows(`/profiles?id=eq.${encodeURIComponent(body.id)}&select=username,email`);
  if (!profile) return fail(404, 'No such student');

  const res = await rest('/subscriptions?on_conflict=user_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      user_id: body.id, expires_at: expires.toISOString(), granted_at: new Date().toISOString(),
      granted_by: caller.email, note,
    }),
  });
  if (!res.ok) return fail(502, 'Could not save the pass', `${res.status} ${await res.text()}`);
  const [row] = await res.json();
  await logAction(caller, 'grant_pass', body.id, { username: profile.username, email: profile.email, expires_at: row.expires_at, note });
  return json(200, { ok: true, pass: { ...row, live: true } });
}

/* Forgets the devices a pass is held to, so the student's next phone and
   tablet/computer can take the slots (a lost or replaced device). */
async function resetDevices(id, caller) {
  if (!UUID.test(id || '')) return fail(400, 'Invalid user id');
  const res = await rest(`/user_devices?user_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } });
  if (!res.ok) return fail(502, 'Could not reset the devices', `${res.status} ${await res.text()}`);
  const removed = await res.json();
  await logAction(caller, 'reset_devices', id, { devices: removed.map((d) => `${d.slot}: ${d.label || '?'}`) });
  return json(200, { ok: true, devices: [] });
}

async function revokePass(id, caller) {
  if (!UUID.test(id || '')) return fail(400, 'Invalid user id');
  const res = await rest(`/subscriptions?user_id=eq.${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  });
  if (!res.ok) return fail(502, 'Could not remove the pass', `${res.status} ${await res.text()}`);
  const [row] = await res.json();
  if (row) await logAction(caller, 'revoke_pass', id, { expires_at: row.expires_at, note: row.note });
  return json(200, { ok: true });
}

/* ── Teachers (Labobo Live) ───────────────────────────────────────── */

/* Every teacher, with whether their account has a university address. */
async function teachersView() {
  const list = await rows('/teachers?select=user_id,email,subjects,granted_by,granted_at&order=granted_at.desc');
  if (!list.length) return { teachers: [] };
  const ids = list.map((t) => t.user_id).join(',');
  const [profiles, uni] = await Promise.all([
    rows(`/profiles?id=in.(${ids})&select=id,username,email`),
    rows(`/university_emails?user_id=in.(${ids})&verified_at=not.is.null&select=user_id,email`),
  ]);
  return {
    teachers: list.map((t) => {
      const p = profiles.find((x) => x.id === t.user_id);
      const signIn = (p?.email || t.email || '').toLowerCase();
      return {
        ...t,
        username: p?.username || null,
        email: p?.email || t.email,
        uni_email: signIn.endsWith('@eu.edu.ge') ? signIn : uni.find((u) => u.user_id === t.user_id)?.email || null,
      };
    }),
  };
}

/* Question banks a teacher may use (bank table names, known ones only). */
const cleanSubjects = (list) => [...new Set((Array.isArray(list) ? list : []).filter((t) => BANKS.some((b) => b.tables.includes(t))))];

/* Makes the account with this sign-in email a teacher, with the subjects ticked. */
async function grantTeacher(body, caller) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'Enter the teacher\'s sign-in email');
  const [profile] = await rows(`/profiles?email=ilike.${encodeURIComponent(email)}&select=id,username,email`);
  if (!profile) return fail(404, 'No account uses that email. Ask the teacher to sign in once first.');
  const res = await rest('/teachers?on_conflict=user_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      user_id: profile.id, email: profile.email, subjects: cleanSubjects(body.subjects),
      granted_by: caller.email, granted_at: new Date().toISOString(),
    }),
  });
  if (!res.ok) return fail(502, 'Could not add the teacher', `${res.status} ${await res.text()}`);
  await logAction(caller, 'grant_teacher', profile.id, { email: profile.email, username: profile.username, subjects: cleanSubjects(body.subjects) });
  return json(200, { ok: true });
}

/* Changes which subjects a teacher may use. */
async function setTeacherSubjects(body, caller) {
  if (!UUID.test(body.id || '')) return fail(400, 'Invalid user id');
  const subjects = cleanSubjects(body.subjects);
  const res = await rest(`/teachers?user_id=eq.${encodeURIComponent(body.id)}`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ subjects }),
  });
  if (!res.ok) return fail(502, 'Could not save the subjects', `${res.status} ${await res.text()}`);
  if (!(await res.json()).length) return fail(404, 'Not a teacher');
  await logAction(caller, 'set_teacher_subjects', body.id, { subjects });
  return json(200, { ok: true, subjects });
}

/* ── Teachers' shared questions ───────────────────────────────────── */

/* Teachers' own questions they allowed Labobo to use, waiting for an admin. */
async function sharedQuestionsView() {
  const list = await rows('/custom_questions?review_status=eq.pending&select=id,owner,q,options,answer,explanation,created_at&order=created_at.asc&limit=200');
  if (!list.length) return { questions: [] };
  const owners = [...new Set(list.map((q) => q.owner))].join(',');
  const profiles = await rows(`/profiles?id=in.(${owners})&select=id,username,email`);
  return {
    questions: list.map((q) => {
      const p = profiles.find((x) => x.id === q.owner);
      return { ...q, teacher: p?.username || p?.email || 'Teacher', teacher_email: p?.email || null };
    }),
  };
}

/* The lectures (raw topic values) of one bank, in bank order, for the "add to" picker. */
async function bankTopicsView(table) {
  if (!BANKS.some((b) => b.tables.includes(table))) return null;
  // Supabase returns at most 1000 rows per request, so page through.
  const seen = new Set(); const topics = [];
  for (let from = 0; ; from += 1000) {
    const res = await rest(`/${table}?select=topic&order=ord.asc.nullslast,id.asc`, { headers: { Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
    if (!res.ok) throw new Error(`bank_topics ${res.status} ${await res.text()}`);
    const batch = await res.json();
    for (const r of batch) if (r.topic && !seen.has(r.topic)) { seen.add(r.topic); topics.push(r.topic); }
    if (batch.length < 1000) break;
  }
  return { topics };
}

const WITH_DISPLAY_TOPIC = ['clinical_skills', 'clinical_skills_2', 'clinical_skills_3', 'clinical_skills_4'];

/* Copies a shared question into a bank lecture, so every student can practise it. */
async function approveShared(body, caller) {
  if (!UUID.test(body.id || '')) return fail(400, 'Invalid question');
  const table = body.table;
  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  if (!BANKS.some((b) => b.tables.includes(table)) || !topic) return fail(400, 'Choose a subject and a lecture');
  const [q] = await rows(`/custom_questions?id=eq.${body.id}&review_status=eq.pending&select=id,q,options,answer,explanation`);
  if (!q) return fail(404, 'That question is no longer waiting');
  const [last] = await rows(`/${table}?select=ord&order=ord.desc.nullslast&limit=1`);
  const row = {
    ord: (Number(last?.ord) || 0) + 1, topic, q: q.q, options: q.options, answer: q.answer, explanation: q.explanation || '',
    ...(WITH_DISPLAY_TOPIC.includes(table) ? { display_topic: topic } : {}),
  };
  const ins = await rest(`/${table}`, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
  if (!ins.ok) return fail(502, 'Could not add it to the bank', `${ins.status} ${await ins.text()}`);
  const [added] = await ins.json();
  const upd = await rest(`/custom_questions?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'approved', updated_at: new Date().toISOString() }) });
  if (!upd.ok) console.error('[shared] approved but status not saved', upd.status, await upd.text());
  await logAction(caller, 'approve_shared_question', q.id, { table, topic, bank_id: added?.id });
  return json(200, { ok: true, table, id: added?.id });
}

async function rejectShared(id, caller) {
  if (!UUID.test(id || '')) return fail(400, 'Invalid question');
  const res = await rest(`/custom_questions?id=eq.${id}&review_status=eq.pending`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ review_status: 'rejected', updated_at: new Date().toISOString() }),
  });
  if (!res.ok) return fail(502, 'Could not reject it', `${res.status} ${await res.text()}`);
  if (!(await res.json()).length) return fail(404, 'That question is no longer waiting');
  await logAction(caller, 'reject_shared_question', id, {});
  return json(200, { ok: true });
}

async function revokeTeacher(id, caller) {
  if (!UUID.test(id || '')) return fail(400, 'Invalid user id');
  const res = await rest(`/teachers?user_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } });
  if (!res.ok) return fail(502, 'Could not remove the teacher', `${res.status} ${await res.text()}`);
  const [row] = await res.json();
  if (row) await logAction(caller, 'revoke_teacher', id, { email: row.email });
  return json(200, { ok: true });
}

/* ── Payments ─────────────────────────────────────────────────────── */

const RECEIPTS = 'receipts';
const RECEIPT_LINK_SECONDS = 3600;

/* A link to one receipt that works for an hour. The bucket is private, so
   this is the only way a receipt is ever shown; null if it can't be made. */
async function receiptLink(path) {
  try {
    const res = await fetch(`${SUPA_URL}/storage/v1/object/sign/${RECEIPTS}/${path}`, {
      method: 'POST',
      headers: { ...dbHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresIn: RECEIPT_LINK_SECONDS }),
    });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    const { signedURL } = await res.json();
    return signedURL ? `${SUPA_URL}/storage/v1${signedURL}` : null;
  } catch (e) {
    console.error('[admin] receipt link', path, e);
    return null;
  }
}

/* Receipts students uploaded, waiting ones first, each with who sent it. */
async function paymentsView() {
  const list = await rows('/payment_requests?select=id,user_id,reference,receipt_path,status,created_at,decided_at,decided_by,note&order=created_at.desc&limit=200');
  const ids = [...new Set(list.map((p) => p.user_id))];
  const profiles = ids.length ? await rows(`/profiles?id=in.(${ids.join(',')})&select=id,username,email,semester`) : [];
  const who = new Map(profiles.map((p) => [p.id, p]));
  // A receipt from a student who already has a pass is most likely the same
  // payment sent twice: say so on the card instead of letting it pass unseen.
  const passes = ids.length
    ? await rows(`/subscriptions?user_id=in.(${ids.join(',')})&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=user_id,expires_at`)
    : [];
  const passUntil = new Map(passes.map((s) => [s.user_id, s.expires_at]));
  const items = await Promise.all(list.map(async (p) => ({
    pass_until: p.status === 'pending' ? passUntil.get(p.user_id) ?? null : null,
    id: p.id, user_id: p.user_id, reference: p.reference, status: p.status,
    created_at: p.created_at, decided_at: p.decided_at, decided_by: p.decided_by, note: p.note,
    username: who.get(p.user_id)?.username ?? null,
    email: who.get(p.user_id)?.email ?? null,
    semester: who.get(p.user_id)?.semester ?? null,
    is_pdf: p.receipt_path.endsWith('.pdf'),
    // Only waiting receipts need looking at; skip the signing for the rest.
    receipt_url: p.status === 'pending' ? await receiptLink(p.receipt_path) : null,
  })));
  const rank = { pending: 0, approved: 1, rejected: 2 };
  return { items: items.sort((a, b) => rank[a.status] - rank[b.status]) };
}

/* Approving a receipt switches the student's pass on until `expires_at` and
   closes the request; rejecting closes it with a note the student sees. */
async function decidePayment(body, caller, approve) {
  const n = Number(body.id);
  if (!Number.isInteger(n) || n <= 0) return fail(400, 'Invalid id');
  const [request] = await rows(`/payment_requests?id=eq.${n}&select=id,user_id,reference,status`);
  if (!request) return fail(404, 'No such payment');
  if (request.status !== 'pending') return fail(409, 'This payment has already been dealt with');

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : null;
  let pass = null;
  if (approve) {
    const granted = await grantPass({ id: request.user_id, expires_at: body.expires_at, note: `Receipt ${request.reference}` }, caller);
    if (granted.statusCode !== 200) return granted;
    pass = JSON.parse(granted.body).pass;
  }

  const res = await rest(`/payment_requests?id=eq.${n}&status=eq.pending`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      status: approve ? 'approved' : 'rejected', decided_at: new Date().toISOString(), decided_by: caller.email, note,
    }),
  });
  if (!res.ok) return fail(502, 'Could not update the payment', `${res.status} ${await res.text()}`);
  await logAction(caller, approve ? 'approve_payment' : 'reject_payment', request.user_id, {
    reference: request.reference, expires_at: pass?.expires_at ?? null, note,
  });
  return json(200, { ok: true });
}

/* ── Announcements ────────────────────────────────────────────────── */

const TONES = new Set(['info', 'warning', 'success']);

async function announcementsView() {
  const list = await rows('/announcements?select=id,message,tone,semester,starts_at,ends_at,created_at,created_by&order=created_at.desc&limit=50');
  const now = Date.now();
  return {
    items: list.map((a) => ({
      ...a,
      live: new Date(a.starts_at) <= now && (!a.ends_at || new Date(a.ends_at) > now),
    })),
  };
}

async function createAnnouncement(body, caller) {
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > 500) return fail(400, 'The message must be 1-500 characters');
  const tone = TONES.has(body.tone) ? body.tone : 'info';
  const semester = ['1', '2', '3', '4'].includes(body.semester) ? body.semester : null;
  let endsAt = null;
  if (body.ends_at) {
    const d = new Date(body.ends_at);
    if (isNaN(d) || d <= new Date()) return fail(400, 'The end date must be in the future');
    endsAt = d.toISOString();
  }
  const res = await rest('/announcements', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ message, tone, semester, ends_at: endsAt, created_by: caller.email }),
  });
  if (!res.ok) return fail(502, 'Could not post the announcement', `${res.status} ${await res.text()}`);
  const [row] = await res.json();
  await logAction(caller, 'create_announcement', row?.id, { message, tone, semester, ends_at: endsAt });
  return json(200, { ok: true, item: row });
}

async function endAnnouncement(id, caller) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return fail(400, 'Invalid id');
  const now = new Date().toISOString();
  const res = await rest(`/announcements?id=eq.${n}&or=(ends_at.is.null,ends_at.gt.${now})`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ ends_at: now }),
  });
  if (!res.ok) return fail(502, 'Could not end the announcement', `${res.status} ${await res.text()}`);
  const [row] = await res.json();
  if (row) await logAction(caller, 'end_announcement', n, { message: row.message });
  return json(200, { ok: true });
}

/* ── Reviews ──────────────────────────────────────────────────────── */

const REVIEW_STATUSES = new Set(['approved', 'hidden', 'pending']);

/* Each review with `author`: who wrote it, whatever name it is shown under.
   An anonymous review is anonymous to other students, not to the admins who
   decide whether it goes on the home page. */
/* Browser crash reports from the last 14 days, grouped: one row per
   fingerprint with how often, how many students, when last, and the newest
   copy's details. */
async function errorsView() {
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const list = await rows(`/client_errors?at=gte.${since}&select=at,user_id,kind,message,stack,url,user_agent,release,fingerprint&order=at.desc&limit=2000`);
  const groups = new Map();
  for (const e of list) {
    let g = groups.get(e.fingerprint);
    if (!g) {
      g = { fingerprint: e.fingerprint, count: 0, users: new Set(), first: e.at, last: e.at, sample: e };
      groups.set(e.fingerprint, g);
    }
    g.count++;
    if (e.user_id) g.users.add(e.user_id);
    if (e.at < g.first) g.first = e.at;
  }
  return {
    total: list.length,
    groups: [...groups.values()]
      .map(({ users, ...g }) => ({ ...g, users: users.size }))
      .sort((a, b) => b.last.localeCompare(a.last)),
  };
}

async function reviewsView() {
  const list = await rows('/reviews?select=id,user_id,name,anonymous,rating,body,status,created_at,updated_at,decided_at,decided_by&order=updated_at.desc&limit=200');
  const ids = [...new Set(list.map((r) => r.user_id).filter(Boolean))];
  const profiles = ids.length
    ? await rows(`/profiles?id=in.(${ids.join(',')})&select=id,username,email`).catch(() => [])
    : [];
  const who = new Map(profiles.map((p) => [p.id, p.username || p.email]));
  const rank = { pending: 0, approved: 1, hidden: 2 };
  return {
    items: list
      .map(({ user_id: userId, ...r }) => ({ ...r, author: who.get(userId) ?? null }))
      .sort((a, b) => rank[a.status] - rank[b.status]),
  };
}

async function setReviewStatus(body, caller) {
  const n = Number(body.id);
  if (!Number.isInteger(n) || n <= 0) return fail(400, 'Invalid id');
  if (!REVIEW_STATUSES.has(body.status)) return fail(400, 'Invalid status');
  const res = await rest(`/reviews?id=eq.${n}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ status: body.status, decided_at: new Date().toISOString(), decided_by: caller.email }),
  });
  if (!res.ok) return fail(502, 'Could not update the review', `${res.status} ${await res.text()}`);
  const [row] = await res.json();
  if (!row) return fail(404, 'No such review');
  await logAction(caller, `review_${body.status}`, n, { name: row.name, rating: row.rating });
  return json(200, { ok: true });
}

/* ── Log ──────────────────────────────────────────────────────────── */

const logView = async () => ({
  items: await rows('/admin_log?select=id,at,admin_email,action,target,details&order=at.desc&limit=200'),
});

/* ── Handler ──────────────────────────────────────────────────────── */

exports.handler = async (event) => {
  // Same-origin only: no CORS headers, preflights get an empty 204.
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, body: '' };

  const caller = await verifyUser(event);
  if (!caller) return fail(401, 'Sign in required');

  // Answers any signed-in user, so the app can decide whether to show the link.
  if (event.httpMethod === 'GET' && event.queryStringParameters?.view === 'me') {
    return json(200, { admin: isAdmin(caller) });
  }

  if (!isAdmin(caller)) return fail(403, 'Not allowed');

  try {
    if (event.httpMethod === 'GET') {
      dbHeaders(); // throws with the real reason if SUPA_SERVICE_KEY is missing
      const { view, user, tz: rawTz } = event.queryStringParameters || {};
      const tz = zone(rawTz);
      if (view === 'users') return json(200, await usersView());
      if (view === 'users_csv') return await usersCsv(caller);
      if (view === 'questions') return json(200, await questionsView());
      if (view === 'announcements') return json(200, await announcementsView());
      if (view === 'reviews') return json(200, await reviewsView());
      if (view === 'errors') return json(200, await errorsView());
      if (view === 'payments') return json(200, await paymentsView());
      if (view === 'log') return json(200, await logView());
      if (view === 'teachers') return json(200, await teachersView());
      if (view === 'shared_questions') return json(200, await sharedQuestionsView());
      if (view === 'bank_topics') {
        const out = await bankTopicsView(event.queryStringParameters.table);
        return out ? json(200, out) : fail(400, 'Unknown bank');
      }
      if (user) {
        if (!UUID.test(user)) return fail(400, 'Invalid user id');
        const detail = await userDetail(user, tz);
        return detail ? json(200, detail) : fail(404, 'No such student');
      }
      return json(200, await snapshot(tz));
    }

    if (event.httpMethod === 'POST') {
      const body = parseBody(event);
      if (!body) return fail(400, 'Body must be a JSON object');
      switch (body.action) {
        case 'resolve_reports': return await setReportsResolved(body.ids, caller, true);
        case 'reopen_reports': return await setReportsResolved(body.ids, caller, false);
        case 'delete_user': return await deleteUser(body.id, caller);
        case 'grant_pass': return await grantPass(body, caller);
        case 'revoke_pass': return await revokePass(body.id, caller);
        case 'reset_devices': return await resetDevices(body.id, caller);
        case 'approve_payment': return await decidePayment(body, caller, true);
        case 'reject_payment': return await decidePayment(body, caller, false);
        case 'create_announcement': return await createAnnouncement(body, caller);
        case 'end_announcement': return await endAnnouncement(body.id, caller);
        case 'set_review_status': return await setReviewStatus(body, caller);
        case 'grant_teacher': return await grantTeacher(body, caller);
        case 'revoke_teacher': return await revokeTeacher(body.id, caller);
        case 'set_teacher_subjects': return await setTeacherSubjects(body, caller);
        case 'approve_shared': return await approveShared(body, caller);
        case 'reject_shared': return await rejectShared(body.id, caller);
        default: return fail(400, 'Unknown action');
      }
    }

    return fail(405, 'Method not allowed');
  } catch (e) {
    return fail(500, 'Admin data is unavailable right now', e);
  }
};
