import {
  afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild,
} from '@angular/core';
import { IonApp, IonIcon } from '@ionic/angular/standalone';
import {
  dictionaryWords, deleteWord, emptyStudy, englishKey, grade, reviewAgain, saveWord, startDuePractice,
  type SaveResult, type StudyState, type Word, type WordDraft,
} from '@mywords/core';
import {
  add, checkmark, clipboardOutline, close, journal, journalOutline, languageOutline, searchOutline, settingsOutline,
} from 'ionicons/icons';
import {
  consumeTranslatorAccessLink, isTranslatorAccessCode, loadTranslatorAccess, saveTranslatorAccess, translate,
  TranslatorError,
} from './translator';
import { StudyStore } from './study-store';
import { acknowledgeQuickAdd, loadQuickAdd, quickAddText } from './quick-add';

type Tab = 'practice' | 'dictionary';
type Editor = { word?: Word; returnTab: Tab };
const quickAddLimit = 200;
const clipboardLengthMessage = 'Copy a word or phrase of 200 characters or fewer.';

function sameWord(expected: Word, actual?: Word): boolean {
  return expected.english === actual?.english && expected.ukrainian === actual.ukrainian;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [IonApp, IonIcon],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent {
  private readonly store = inject(StudyStore);
  private readonly injector = inject(Injector);
  private readonly state = signal(emptyStudy());
  private retryAction?: () => void;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private readonly deleteDialog = viewChild<ElementRef<HTMLDialogElement>>('deleteDialog');
  private readonly accessDialog = viewChild<ElementRef<HTMLDialogElement>>('accessDialog');
  private readonly accessInput = viewChild<ElementRef<HTMLInputElement>>('accessInput');
  private readonly englishInput = viewChild<ElementRef<HTMLInputElement>>('englishInput');
  private readonly translateButton = viewChild<ElementRef<HTMLButtonElement>>('translateButton');
  private readonly ukrainianInput = viewChild<ElementRef<HTMLInputElement>>('ukrainianInput');
  private translationTask?: AbortController;
  private quickAddTask?: AbortController;
  private quickAddChecked = false;
  private quickAddWaiting = false;
  private lastImportedId?: string;
  private readonly screen = viewChild<ElementRef<HTMLElement>>('screen');
  private readonly translatorAccess = signal(consumeTranslatorAccessLink() ?? loadTranslatorAccess());

  readonly icons = {
    add, checkmark, clipboardOutline, close, journal, journalOutline, languageOutline, searchOutline, settingsOutline,
  };
  readonly hasTranslatorAccess = computed(() => !!this.translatorAccess());
  readonly accessError = signal('');
  readonly translating = signal(false);
  readonly translationOptions = signal<string[]>([]);
  readonly translationError = signal('');
  readonly readingClipboard = signal(false);
  readonly clipboardMessage = signal('');
  readonly nativePaste = signal(false);

  readonly tab = signal<Tab>('practice');
  readonly editor = signal<Editor | null>(null);
  readonly draft = signal<WordDraft>({ english: '', ukrainian: '' });
  readonly query = signal('');
  readonly duplicate = signal<Word | null>(null);
  readonly wordToDelete = signal<Word | null>(null);
  readonly revealed = signal(false);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly toast = signal('');

  readonly words = computed(() => this.state().words);
  readonly filteredWords = computed(() => dictionaryWords(this.words(), this.query()));
  readonly session = computed(() => this.state().session);
  readonly current = computed(() => this.words().find(word => word.id === this.session()?.pending[0]));
  readonly segments = computed(() => {
    const session = this.session();
    return session ? [...session.completed, ...session.pending] : [];
  });
  readonly cardNumber = computed(() => (this.session()?.completed.length ?? 0) + 1);
  readonly canSave = computed(() =>
    !!this.draft().english.trim() && !!this.draft().ukrainian.trim() && !this.busy() && !this.duplicate());

  readonly canTranslate = computed(() =>
    !!this.draft().english.trim() && !this.busy() && !this.translating());

  constructor() {
    const refresh = () => {
      if (this.loaded() && this.tab() === 'practice' && !this.editor() &&
          !this.session()?.pending.length && !this.error()) this.refresh();
    };
    const refreshTimer = setInterval(refresh, 15_000);
    const importAccess = () => {
      const access = consumeTranslatorAccessLink();
      if (access && access !== this.translatorAccess()) {
        this.setTranslatorAccess(access);
      }
    };
    const checkQuickAdd = () => { void this.checkQuickAdd(); };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        this.quickAddChecked = false;
        this.quickAddTask?.abort();
      } else {
        checkQuickAdd();
      }
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('hashchange', importAccess);
    window.addEventListener('pageshow', checkQuickAdd);
    document.addEventListener('visibilitychange', onVisibilityChange);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(refreshTimer);
      clearTimeout(this.toastTimer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('hashchange', importAccess);
      window.removeEventListener('pageshow', checkQuickAdd);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      this.quickAddTask?.abort();
      this.clearTranslation();
    });
    this.refresh();
  }

  selectTab(tab: Tab): void {
    this.clipboardMessage.set('');
    this.tab.set(tab);
    this.scrollToTop();
    if (tab === 'practice' && !this.error()) this.refresh();
  }

  private refresh(): void {
    this.update(state => startDuePractice(state, Date.now()), () => this.loaded.set(true));
  }

  reveal(): void {
    if (!this.busy() && this.current()) this.revealed.set(true);
  }

  rate(outcome: 'again' | 'got-it'): void {
    const word = this.current();
    const session = this.session();
    if (!word || !session || !this.revealed()) return;

    const wasRepeated = session.repeated.includes(word.id);
    this.update(state => {
      const current = state.session;
      const latest = state.words.find(item => item.id === word.id);
      if (!sameWord(word, latest) || current?.mode !== session.mode ||
          current.repeated.includes(word.id) !== wasRepeated) return state;
      return grade(state, word.id, outcome, Date.now());
    }, () => this.revealed.set(false));
  }

  reviewAgain(): void {
    this.update(state => {
      const scheduled = startDuePractice(state, Date.now());
      return scheduled.session?.pending.length ? scheduled : reviewAgain(scheduled);
    }, () => this.revealed.set(false));
  }

  openEditor(word?: Word): void {
    if (!this.loaded() || this.busy()) return;
    this.clearTranslation();
    this.clipboardMessage.set('');
    this.nativePaste.set(false);
    this.editor.set({ word, returnTab: this.editor()?.returnTab ?? this.tab() });
    this.draft.set({ english: word?.english ?? '', ukrainian: word?.ukrainian ?? '' });
    this.duplicate.set(null);
    this.error.set('');
    this.retryAction = undefined;
    this.scrollToTop();
  }

  cancelEditor(): void {
    const editor = this.editor();
    if (!editor || this.busy()) return;
    this.clearTranslation();
    this.editor.set(null);
    this.duplicate.set(null);
    this.error.set('');
    this.retryAction = undefined;
    this.selectTab(editor.returnTab);
    this.continueQuickAdd();
  }

  setDraft(field: keyof WordDraft, event: Event): void {
    if (field === 'english') {
      this.nativePaste.set(false);
      this.clipboardMessage.set('');
    }
    this.updateDraft(field, (event.target as HTMLInputElement).value);
  }

  private updateDraft(field: keyof WordDraft, value: string): void {
    this.clearTranslation();
    this.draft.update(draft => ({ ...draft, [field]: value }));
    if (field === 'english') this.duplicate.set(null);
    this.error.set('');
    this.retryAction = undefined;
  }

  async pasteWord(): Promise<void> {
    if (!this.canOpenQuickAdd()) return;
    this.clipboardMessage.set('');
    this.readingClipboard.set(true);
    const originalTab = this.tab();
    let text: string | undefined;
    try {
      text = quickAddText(await navigator.clipboard.readText());
    } catch {
      // Safari or browser policy can require the native Paste menu instead.
    } finally {
      this.readingClipboard.set(false);
    }
    if (!this.canOpenQuickAdd() || this.tab() !== originalTab) return;
    if (text === undefined) {
      this.openEditor();
      this.nativePaste.set(true);
      afterNextRender(() => this.englishInput()?.nativeElement.focus(), { injector: this.injector });
    } else if (text) {
      if (Array.from(text).length > quickAddLimit) {
        this.clipboardMessage.set(clipboardLengthMessage);
      } else {
        this.openEditor();
        this.fillQuickAdd(text);
      }
    } else {
      this.clipboardMessage.set('Copy a word or phrase, then tap Paste.');
    }
    this.continueQuickAdd();
  }

  handleNativePaste(event: ClipboardEvent): void {
    if (!this.nativePaste() || !event.clipboardData) return;
    event.preventDefault();
    const text = quickAddText(event.clipboardData.getData('text/plain'));
    if (Array.from(text).length > quickAddLimit) this.clipboardMessage.set(clipboardLengthMessage);
    else if (text) this.fillQuickAdd(text);
  }

  private canOpenQuickAdd(): boolean {
    return this.loaded() && !this.busy() && !this.editor() && !this.readingClipboard() &&
      !this.accessDialog()?.nativeElement.open;
  }

  private fillQuickAdd(text: string): void {
    this.nativePaste.set(false);
    this.clipboardMessage.set('');
    this.updateDraft('english', text);
    const key = englishKey(text);
    const existing = this.words().find(word => englishKey(word.english) === key);
    if (existing) this.duplicate.set(existing);
    else if (this.translatorAccess() && navigator.onLine) void this.suggestTranslations();
  }

  private async checkQuickAdd(): Promise<void> {
    const access = this.translatorAccess();
    if (this.quickAddChecked || this.quickAddTask || !access || !navigator.onLine || !this.loaded() || this.busy() ||
        document.visibilityState !== 'visible' ||
        !(window.matchMedia('(display-mode: standalone)').matches ||
          (navigator as Navigator & { standalone?: boolean }).standalone === true)) return;

    this.quickAddChecked = true;
    this.quickAddWaiting = false;
    const task = new AbortController();
    this.quickAddTask = task;
    try {
      const item = await loadQuickAdd(access, task.signal);
      if (!item || task.signal.aborted || access !== this.translatorAccess()) return;
      if (item.id !== this.lastImportedId) {
        if (!this.canOpenQuickAdd()) {
          this.quickAddWaiting = true;
          return;
        }
        const text = quickAddText(item.text);
        if (text && Array.from(text).length <= quickAddLimit) {
          this.openEditor();
          this.fillQuickAdd(text);
        }
        this.lastImportedId = item.id;
      }
      if (await acknowledgeQuickAdd(item.id, access) && this.lastImportedId === item.id) {
        this.lastImportedId = undefined;
        this.quickAddWaiting = true;
      }
    } catch {
      // A pending share remains available on the next launch or resume.
    } finally {
      this.quickAddTask = undefined;
      this.continueQuickAdd();
      if (task.signal.aborted) void this.checkQuickAdd();
    }
  }

  private continueQuickAdd(): void {
    if (!this.quickAddWaiting || this.quickAddTask || !this.canOpenQuickAdd()) return;
    this.quickAddWaiting = false;
    this.quickAddChecked = false;
    void this.checkQuickAdd();
  }

  async suggestTranslations(): Promise<void> {
    if (!this.canTranslate()) return;
    const access = this.translatorAccess();
    if (!navigator.onLine) {
      this.clearTranslation();
      this.translationError.set('Connect to the internet for suggestions, or enter your own translation.');
      return;
    }
    if (!access) {
      this.openTranslatorSettings();
      return;
    }

    this.clearTranslation();
    const task = new AbortController();
    this.translationTask = task;
    this.translating.set(true);
    try {
      const options = await translate(this.draft().english.trim(), access, task.signal);
      if (task.signal.aborted) return;
      const choices = [...new Set(options.map(option => option.trim()).filter(Boolean))].slice(0, 5);
      if (!choices.length) {
        this.translationError.set('No translations found. Try again or enter your own.');
      }
      this.translationOptions.set(choices);
    } catch (error) {
      if (task.signal.aborted) return;
      if (!navigator.onLine) {
        this.translationError.set('Connect to the internet for suggestions, or enter your own translation.');
      } else if (error instanceof TranslatorError && error.status === 401) {
        const saved = loadTranslatorAccess();
        const updated = saved === access ? null : saved;
        // A different tab may replace the shared code at any time.
        this.translatorAccess.set(updated);
        this.translationError.set(updated
          ? 'Translation access changed. Request suggestions again.'
          : 'Translation access was rejected. Enter a new access code in Settings.');
      } else if (error instanceof TranslatorError && error.status === 429) {
        this.translationError.set('The translation limit has been reached. Try again later or enter your own.');
      } else {
        this.translationError.set('Translation suggestions are unavailable. Try again or enter your own.');
      }
    } finally {
      if (!task.signal.aborted) {
        this.translating.set(false);
        this.translationTask = undefined;
      }
    }
  }

  openTranslatorSettings(): void {
    this.accessError.set('');
    this.accessDialog()?.nativeElement.showModal();
  }

  closeTranslatorSettings(): void {
    const input = this.accessInput()?.nativeElement;
    if (input) input.value = '';
    this.accessDialog()?.nativeElement.close();
    this.accessError.set('');
  }

  saveTranslatorSettings(value: string): void {
    const access = value.trim();
    if (!isTranslatorAccessCode(access)) {
      this.accessError.set('Enter the 64-character translation access code.');
      return;
    }
    saveTranslatorAccess(access);
    this.setTranslatorAccess(access);
    afterNextRender(() => {
      const target = this.canTranslate() ? this.translateButton() : this.englishInput();
      target?.nativeElement.focus();
    }, { injector: this.injector });
  }

  private setTranslatorAccess(access: string): void {
    this.translatorAccess.set(access);
    this.clearTranslation();
    this.closeTranslatorSettings();
  }

  private clearTranslation(): void {
    this.translationTask?.abort();
    this.translationTask = undefined;
    this.translating.set(false);
    this.translationOptions.set([]);
    this.translationError.set('');
  }

  selectTranslation(option: string): void {
    this.updateDraft('ukrainian', option);
    this.ukrainianInput()?.nativeElement.focus();
  }

  save(): void {
    const editor = this.editor();
    if (!editor || !this.canSave()) return;

    const draft = this.draft();
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    void this.run(async () => {
      const editedCurrent = this.current()?.id === editor.word?.id;
      const update = await this.store.update<SaveResult | { status: 'conflict' }>(state => {
        if (editor.word && !sameWord(editor.word, state.words.find(item => item.id === editor.word?.id))) {
          return { state, result: { status: 'conflict' as const } };
        }
        const result = saveWord(state, draft, id, Date.now(), editor.word?.id);
        return { state: result.status === 'saved' ? result.state : state, result };
      });

      this.state.set(update.state);
      if (update.result.status === 'duplicate') {
        this.duplicate.set(update.result.word);
      } else if (update.result.status === 'saved') {
        if (editedCurrent) this.revealed.set(false);
        this.finishEditor(editor.word?.id ? 'Changes saved' : 'Word saved');
      } else {
        this.error.set('This word changed. Return to Dictionary and reopen it.');
      }
    });
  }

  confirmDelete(): void {
    const word = this.editor()?.word;
    if (!word || this.busy()) return;
    this.wordToDelete.set(word);
    this.deleteDialog()?.nativeElement.showModal();
  }

  closeDelete(): void {
    this.deleteDialog()?.nativeElement.close();
    this.wordToDelete.set(null);
  }

  delete(): void {
    const word = this.wordToDelete();
    if (!word || this.busy()) return;

    this.closeDelete();
    const deletingCurrent = this.current()?.id === word.id;
    void this.run(async () => {
      const update = await this.store.update(state => {
        const latest = state.words.find(item => item.id === word.id);
        if (!sameWord(word, latest)) return { state, result: false };
        return { state: startDuePractice(deleteWord(state, word.id), Date.now()), result: true };
      });
      this.state.set(update.state);
      if (deletingCurrent) this.revealed.set(false);
      if (update.result) {
        this.finishEditor('Word deleted');
      } else {
        this.error.set('This word changed. Return to Dictionary and reopen it.');
      }
    });
  }

  retry(): void {
    this.retryAction?.();
  }

  private finishEditor(message: string): void {
    this.clearTranslation();
    this.editor.set(null);
    this.query.set('');
    this.selectTab('dictionary');
    clearTimeout(this.toastTimer);
    this.toast.set(message);
    this.toastTimer = setTimeout(() => this.toast.set(''), 2400);
  }

  private update(change: (state: StudyState) => StudyState, finish: () => void): void {
    void this.run(async () => {
      const update = await this.store.update(state => ({ state: change(state), result: undefined }));
      if (this.current()?.id !== update.state.session?.pending[0]) this.revealed.set(false);
      this.state.set(update.state);
      finish();
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.retryAction = undefined;
    try {
      await action();
    } catch (error) {
      console.error('MyWords storage operation failed', error);
      this.error.set(this.loaded()
        ? 'Your change couldn’t be saved. Try again.'
        : 'MyWords couldn’t load your words. Try again.');
      this.retryAction = () => { void this.run(action); };
    } finally {
      this.busy.set(false);
      this.continueQuickAdd();
      void this.checkQuickAdd();
    }
  }

  private scrollToTop(): void {
    this.screen()?.nativeElement.scrollTo(0, 0);
  }
}
