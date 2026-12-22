import { englishKey, type StudyState } from '@mywords/core';

export function backup(state: StudyState): string {
  return JSON.stringify({ mywords: 1, ...state });
}

export function readBackup(text: string): StudyState | null {
  try {
    const data = JSON.parse(text);
    if (data?.mywords !== 1 || !Array.isArray(data.words) || !data.words.length) return null;
    const { words, session } = data as StudyState;
    const ids = new Set<string>();
    const keys = new Set<string>();
    const valid = (s: string) => typeof s === 'string' && !!s.trim();
    for (const word of words) {
      const { id, english, ukrainian, createdAt, level, dueAt } = word;
      if (!valid(id) || ids.has(id) || !valid(english) || !valid(ukrainian) ||
          keys.has(englishKey(english)) || !Number.isSafeInteger(createdAt) ||
          !Number.isInteger(level) || level < 0 || level > 5 ||
          (dueAt !== null && !Number.isSafeInteger(dueAt))) return null;
      ids.add(id);
      keys.add(englishKey(english));
    }
    if (session !== null) {
      if (!['scheduled', 'manual'].includes(session.mode)) return null;
      const { pending, completed, repeated } = session;
      for (const list of [pending, completed, repeated]) {
        if (!Array.isArray(list) || !list.every(id => ids.has(id)) ||
            new Set(list).size !== list.length) return null;
      }
      if (new Set([...pending, ...completed]).size !== pending.length + completed.length) return null;
    }
    return { words, session };
  } catch {
    return null;
  }
}
