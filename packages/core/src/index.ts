export interface WordDraft {
  english: string;
  ukrainian: string;
}

export interface Word extends WordDraft {
  id: string;
  createdAt: number;
  level: number;
  dueAt: number | null;
}

export interface PracticeSession {
  mode: 'scheduled' | 'manual';
  pending: string[];
  completed: string[];
  repeated: string[];
}

export interface StudyState {
  words: Word[];
  session: PracticeSession | null;
}

export type SaveResult =
  | { status: 'saved'; state: StudyState }
  | { status: 'duplicate'; word: Word }
  | { status: 'invalid' };

const day = 24 * 60 * 60 * 1000;
const intervals = [1, 3, 7, 14, 30];
const deferBy = 10 * 60 * 1000;

export function emptyStudy(): StudyState {
  return { words: [], session: null };
}

export function englishKey(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en');
}

function newSession(mode: PracticeSession['mode'], words: Word[]): PracticeSession {
  return { mode, pending: words.map(word => word.id), completed: [], repeated: [] };
}

export function startDuePractice(state: StudyState, now: number): StudyState {
  if (state.session?.pending.length) return state;

  const due = state.words.filter(word => word.dueAt !== null && word.dueAt <= now)
    .sort((left, right) => left.dueAt! - right.dueAt! || left.createdAt - right.createdAt);
  const fresh = state.words.filter(word => word.dueAt === null)
    .sort((left, right) => left.createdAt - right.createdAt);

  return due.length || fresh.length
    ? { ...state, session: newSession('scheduled', [...due, ...fresh]) }
    : state;
}

export function reviewAgain(state: StudyState): StudyState {
  const words = [...state.words].sort((left, right) => left.createdAt - right.createdAt);
  return { ...state, session: newSession('manual', words) };
}

export function grade(
  state: StudyState, expectedId: string, outcome: 'again' | 'got-it', now: number,
): StudyState {
  const session = state.session;
  if (session?.pending[0] !== expectedId) return state;

  const pending = session.pending.slice(1);
  const completed = [...session.completed];
  const repeated = [...session.repeated];
  const firstAgain = outcome === 'again' && !repeated.includes(expectedId);

  if (firstAgain) {
    pending.push(expectedId);
    repeated.push(expectedId);
  } else {
    completed.push(expectedId);
  }

  const words = state.words.map(word => {
    if (word.id !== expectedId || session.mode === 'manual') return word;
    if (outcome === 'again') {
      return { ...word, level: 0, dueAt: firstAgain ? null : now + deferBy };
    }

    const level = Math.min(word.level + 1, intervals.length);
    return { ...word, level, dueAt: now + intervals[level - 1] * day };
  });

  return { words, session: { ...session, pending, completed, repeated } };
}

export function saveWord(
  state: StudyState, draft: WordDraft, id: string, now: number, editId?: string,
): SaveResult {
  const english = draft.english.trim();
  const ukrainian = draft.ukrainian.trim();
  if (!english || !ukrainian) return { status: 'invalid' };

  const duplicate = state.words.find(word =>
    word.id !== editId && englishKey(word.english) === englishKey(english));
  if (duplicate) return { status: 'duplicate', word: duplicate };

  const existing = state.words.find(word => word.id === editId);
  if (editId && !existing) return { status: 'invalid' };

  const reset = existing && englishKey(existing.english) !== englishKey(english);
  const word: Word = {
    id: existing?.id ?? id,
    english,
    ukrainian,
    createdAt: existing?.createdAt ?? now,
    level: reset ? 0 : existing?.level ?? 0,
    dueAt: reset ? null : existing?.dueAt ?? null,
  };
  const words = existing
    ? state.words.map(item => item.id === editId ? word : item)
    : [...state.words, word];

  let session = state.session;
  if (session && session.pending.length && (!existing || reset)) {
    const isPending = session.pending.includes(word.id);
    session = {
      ...session,
      pending: isPending ? session.pending : [...session.pending, word.id],
      completed: session.completed.filter(item => item !== word.id),
      repeated: session.repeated.filter(item => item !== word.id),
    };
  }

  return { status: 'saved', state: startDuePractice({ words, session }, now) };
}

export function deleteWord(state: StudyState, id: string): StudyState {
  const session = state.session;
  return {
    words: state.words.filter(word => word.id !== id),
    session: session && {
      ...session,
      pending: session.pending.filter(item => item !== id),
      completed: session.completed.filter(item => item !== id),
      repeated: session.repeated.filter(item => item !== id),
    },
  };
}

export function dictionaryWords(words: Word[], query: string): Word[] {
  const search = query.toLowerCase().trim();
  return [...words].reverse().sort((left, right) => right.createdAt - left.createdAt)
    .filter(word => word.english.toLowerCase().includes(search) ||
      word.ukrainian.toLowerCase().includes(search));
}
