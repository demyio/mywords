import { Inject, Injectable, InjectionToken } from '@angular/core';
import { emptyStudy, type StudyState } from '@mywords/core';
import { openDB, type DBSchema } from 'idb';

interface StudyDatabase extends DBSchema {
  study: { key: 'current'; value: StudyState };
}

interface Update<T> {
  state: StudyState;
  result: T;
}

const STUDY_DATABASE = new InjectionToken<string>('Study database', {
  factory: () => 'mywords',
});

@Injectable({ providedIn: 'root' })
export class StudyStore {
  private database?: ReturnType<typeof openDB<StudyDatabase>>;

  constructor(@Inject(STUDY_DATABASE) private readonly name: string) {}

  private connect() {
    this.database ??= openDB<StudyDatabase>(this.name, 1, {
      upgrade(database) {
        database.createObjectStore('study');
      },
      blocking: () => {
        void this.database?.then(database => database.close());
        this.database = undefined;
      },
      terminated: () => { this.database = undefined; },
    }).catch(error => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  async update<T>(change: (state: StudyState) => Update<T>): Promise<Update<T>> {
    const database = await this.connect();
    const transaction = database.transaction('study', 'readwrite');
    try {
      const previous = (await transaction.store.get('current')) ?? emptyStudy();
      const update = change(previous);
      if (update.state !== previous) await transaction.store.put(update.state, 'current');
      await transaction.done;
      return update;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // IndexedDB may have already closed the transaction after a failed request.
      }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }
}
