import { describe, expect, it } from 'vitest';
import {
  deleteWord, dictionaryWords, emptyStudy, grade, reviewAgain, saveWord, startDuePractice,
  type StudyState, type Word,
} from './index';

const day = 86_400_000;
const tenMinutes = 600_000;

function add(state: StudyState, id: string, now: number, english = id): StudyState {
  const saved = saveWord(state, { english, ukrainian: 'слово' }, id, now);
  if (saved.status !== 'saved') throw new Error('Expected word to save');
  return saved.state;
}

describe('review scheduling', () => {
  it('queues oldest due words ahead of new words in creation order', () => {
    const word = (id: string, createdAt: number, dueAt: number | null): Word =>
      ({ id, createdAt, dueAt, level: 0, english: id, ukrainian: 'слово' });
    const words = [
      word('newer new', 5, null), word('later due', 2, 8), word('future', 0, 15),
      word('older new', 3, null), word('oldest due', 4, 7),
    ];
    expect(startDuePractice({ words, session: null }, 10).session?.pending)
      .toEqual(['oldest due', 'later due', 'older new', 'newer new']);
  });

  it('advances through 1, 3, 7, 14 and 30 days and caps at 30 days', () => {
    let state = add(emptyStudy(), 'word', 0);
    let now = 0;

    for (const days of [1, 3, 7, 14, 30, 30]) {
      state = grade(state, 'word', 'got-it', now);
      expect(state.words[0].dueAt).toBe(now + days * day);
      expect(startDuePractice(state, now + days * day - 1)).toBe(state);
      now += days * day;
      state = startDuePractice(state, now);
      expect(state.session?.pending).toEqual(['word']);
    }
    expect(state.words[0].level).toBe(5);
  });

  it('repeats a single card once, resets its level, then defers it for ten minutes', () => {
    let state = add(emptyStudy(), 'word', 0);
    state = startDuePractice(grade(state, 'word', 'got-it', 0), day);
    state = grade(state, 'word', 'again', day);
    expect(state.session).toMatchObject({ pending: ['word'], completed: [], repeated: ['word'] });
    expect(state.words[0].level).toBe(0);
    state = grade(state, 'word', 'again', day);
    expect(state.session).toMatchObject({ pending: [], completed: ['word'] });
    expect(startDuePractice(state, day + tenMinutes - 1)).toBe(state);
    expect(startDuePractice(state, day + tenMinutes).session?.pending).toEqual(['word']);
  });

  it('leaves scheduled review times untouched during manual practice', () => {
    let state = add(emptyStudy(), 'word', 0);
    state = grade(state, 'word', 'got-it', 0);
    const { words } = state;
    state = reviewAgain(state);
    state = grade(state, 'word', 'again', 2);
    state = grade(state, 'word', 'got-it', 3);
    expect(state.words).toEqual(words);
    expect(state.session?.completed).toEqual(['word']);
  });

  it('appends new cards and removes deleted cards from progress while keeping order', () => {
    let state = add(add(emptyStudy(), 'first', 0), 'second', 1);
    state = grade(state, 'first', 'again', 2);
    state = add(state, 'third', 3);
    expect(state.session?.pending).toEqual(['second', 'first', 'third']);
    state = grade(state, 'second', 'got-it', 4);
    state = deleteWord(deleteWord(state, 'first'), 'second');
    expect(state.session).toMatchObject({ pending: ['third'], completed: [], repeated: [] });
  });
});

describe('dictionary', () => {
  it('normalizes English for duplicate checks and preserves review progress for minor edits', () => {
    let state = add(emptyStudy(), 'original', 0, 'A shade');
    state = grade(state, 'original', 'got-it', 0);
    const original = state.words[0];
    expect(saveWord(state, { english: ' A   SHADE ', ukrainian: 'нюанс' }, 'new', 1))
      .toEqual({ status: 'duplicate', word: original });

    const minor = saveWord(state, { english: ' A   SHADE ', ukrainian: 'нюанс' }, '', 1, 'original');
    expect(minor).toMatchObject({
      status: 'saved',
      state: { words: [{ id: 'original', english: 'A   SHADE', ukrainian: 'нюанс', dueAt: day, level: 1 }] },
    });

    const different = saveWord(state, { english: ' nuance ', ukrainian: ' нюанс ' }, '', 1, 'original');
    expect(different).toMatchObject({
      status: 'saved',
      state: {
        words: [{ id: 'original', english: 'nuance', ukrainian: 'нюанс', dueAt: null, level: 0 }],
        session: { pending: ['original'], completed: [] },
      },
    });
  });

  it('filters either language without case sensitivity and lists newest first', () => {
    const state = add(add(emptyStudy(), 'first', 0, 'Nuance'), 'second', 1, 'Shade');
    expect(dictionaryWords(state.words, 'слОВО').map(word => word.id)).toEqual(['second', 'first']);
    expect(dictionaryWords(state.words, ' NUANCE ').map(word => word.id)).toEqual(['first']);
  });
});
