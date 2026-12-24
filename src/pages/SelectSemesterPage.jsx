import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSetSemester } from '../hooks/useProfile.js';
import { SUBJECTS, inSemester } from '../lib/subjects.js';

const SEMESTERS = [
  { id: '1', label: 'Semester 1', fill: 'blue', tilt: -1.4 },
  { id: '2', label: 'Semester 2', fill: 'mint', tilt: 1.3 },
  { id: '3', label: 'Semester 3', fill: 'orange', tilt: 1.2 },
  { id: '4', label: 'Semester 4', fill: 'violet', tilt: -1.1 },
];

/** The semester's subjects by name, from the same list the home page uses,
    so a new subject shows up here by itself. */
const subjectNames = (semester) => Object.values(SUBJECTS)
  .filter((s) => inSemester(s, semester))
  .map((s) => s.title.replace(/ MCQ$/, ''))
  .join(', ');

/** Shown once, right after signup/first login, until a semester is chosen.
    Reachable again any time from the home page to switch. */
export default function SelectSemesterPage() {
  const navigate = useNavigate();
  const setSemester = useSetSemester();
  const [error, setError] = useState('');

  useEffect(() => { document.title = 'Choose your semester — Studywith Labobo'; }, []);

  async function choose(id) {
    setError('');
    try {
      await setSemester.mutateAsync(id);
      navigate('/', { replace: true });
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="semester">
      <h1>Which semester are you in?</h1>
      <p className="lede">
        This decides which subjects you see. You can change it later from your profile menu.
      </p>
      <div className="semester-options">
        {SEMESTERS.map((s, i) => (
          <button key={s.id} type="button" className={'semester-option fill-' + s.fill}
                  style={{ '--tilt': s.tilt + 'deg', '--i': i }}
                  disabled={setSemester.isPending} onClick={() => choose(s.id)}>
            <span className="so-name">{s.label}</span>
            <span className="so-subjects">{subjectNames(s.id)}</span>
          </button>
        ))}
      </div>
      <p className="form-error" role="alert">{error}</p>
    </main>
  );
}
