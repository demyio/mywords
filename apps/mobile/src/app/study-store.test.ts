import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { grade, saveWord, type StudyState } from '@mywords/core';
import { StudyStore } from './study-store';

function withWord(state: StudyState, english: string): StudyState {
  const result = saveWord(state, { english, ukrainian: 'слово' }, english, 0);
  if (result.status !== 'saved') throw new Error('Expected word to save');
  return result.state;
}

it('serializes independent writers and restores queue and word progress across instances', async () => {
  const first = new StudyStore('test-serialized');
  const second = new StudyStore('test-serialized');

  await Promise.all([
    first.update(state => ({ state: withWord(state, 'first'), result: undefined })),
    second.update(state => ({ state: withWord(state, 'second'), result: undefined })),
  ]);

  await first.update(state => ({
    state: grade(state, state.session!.pending[0], 'got-it', 0),
    result: undefined,
  }));

  const reopened = new StudyStore('test-serialized');
  const { state } = await reopened.update(state => ({ state, result: undefined }));
  expect(state.words).toHaveLength(2);
  expect(state.session?.completed).toHaveLength(1);
  expect(state.session?.pending).toHaveLength(1);
  expect(state.words.find(word => word.id === state.session?.completed[0])?.dueAt).toBe(86_400_000);
});

it('retains the last committed snapshot when a write fails and can retry', async () => {
  const store = new StudyStore('test-retry');
  await store.update(state => ({ state: withWord(state, 'first'), result: undefined }));

  await expect(store.update(state => {
    withWord(state, 'failed');
    throw new Error('write failed');
  })).rejects.toThrow('write failed');

  const { state } = await store.update(state => ({ state: withWord(state, 'retry'), result: undefined }));
  expect(state.words.map(word => word.english)).toEqual(['first', 'retry']);
  expect(state.session?.pending).toEqual(['first', 'retry']);
});
