import { backup, readBackup } from './backup';
import {
  afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild,
} from '@angular/core';
import { IonApp, IonIcon } from '@ionic/angular/standalone';
import {
  dictionaryWords, deleteWord, emptyStudy, grade, reviewAgain, saveWord, startDuePractice,
  type SaveResult, type StudyState, type Word, type WordDraft,
} from '@mywords/core';
import {
  add, chevronBack, checkmark, close, journal, journalOutline, languageOutline, searchOutline, settingsOutline,
} from 'ionicons/icons';
import { chatGPT, chatGPTErrorCode, nativeChatGPT, type Connection } from './chatgpt';
import { StudyStore } from './study-store';

type Tab = 'practice' | 'dictionary';
type Editor = { word?: Word; returnTab: Tab };
type TranslationPhase = 'checking' | 'signing-in' | 'translating';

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
  private readonly signInDialog = viewChild<ElementRef<HTMLDialogElement>>('signInDialog');
  private readonly ukrainianInput = viewChild<ElementRef<HTMLInputElement>>('ukrainianInput');
  private translationTask?: AbortController;
  private connectionCheck?: AbortController;
  private readonly screen = viewChild<ElementRef<HTMLElement>>('screen');
  private readonly settingsHeading = viewChild<ElementRef<HTMLHeadingElement>>('settingsHeading');
  private readonly settingsButton = viewChild<ElementRef<HTMLButtonElement>>('settingsButton');
  private readonly accountStatus = viewChild<ElementRef<HTMLElement>>('accountStatus');

  readonly icons = {
    add, chevronBack, checkmark, close, journal, journalOutline, languageOutline, searchOutline, settingsOutline,
  };
  readonly nativeChatGPT = nativeChatGPT;
  readonly settingsOpen = signal(false);
  readonly chatGPTConnection = signal<Connection | null>(null);
  readonly checkingConnection = signal(false);
  readonly accountError = signal('');
  readonly disconnecting = signal(false);
  readonly translationPhase = signal<TranslationPhase | null>(null);
  readonly translationOptions = signal<string[]>([]);
  readonly translationError = signal('');
  readonly usageLimitReached = signal(false);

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
    !!this.draft().english.trim() && !!this.draft().ukrainian.trim() && !this.busy());

  readonly canTranslate = computed(() => !!this.draft().english.trim() &&
    !this.busy() && !this.translationPhase() && !this.disconnecting());

  constructor() {
    const refresh = () => {
      if (this.loaded() && this.tab() === 'practice' && !this.editor() &&
          !this.session()?.pending.length && !this.error()) this.refresh();
    };
    const refreshTimer = setInterval(refresh, 15_000);
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(refreshTimer);
      clearTimeout(this.toastTimer);
      window.removeEventListener('focus', refresh);
      this.clearTranslation();
      this.connectionCheck?.abort();
    });
    this.refresh();
  }

  selectTab(tab: Tab): void {
    this.tab.set(tab);
    this.scrollToTop();
    if (tab === 'practice' && !this.error()) this.refresh();
  }

  readonly staticApp = !!document.querySelector('meta[name="mywords-static"][content="true"]');
  readonly transferMessage = signal('');
  readonly hasWords = computed(() => this.state().words.length > 0);
  readonly backupText = computed(() => backup(this.state()));

  readonly showPrompt = signal(false);

  async copyText(field: HTMLTextAreaElement, prompt = false): Promise<void> {
    if (!prompt) field.select();
    try {
      await navigator.clipboard.writeText(field.value);
      this.transferMessage.set('Copied');
    } catch {
      if (prompt) this.showPrompt.set(true);
      this.transferMessage.set('Select the text and copy it manually.');
    }
  }

  restore(text: string): void {
    const imported = readBackup(text);
    if (!imported) {
      this.transferMessage.set('Paste a valid MyWords backup with at least one word.');
      return;
    }
    void this.run(async () => {
      const update = await this.store.update(state => state.words.length
        ? { state, result: false }
        : { state: startDuePractice(imported, Date.now()), result: true });
      this.state.set(update.state);
      this.query.set('');
      this.revealed.set(false);
      this.transferMessage.set(update.result ? 'Backup restored.' : 'Dictionary already contains words.');
    });
  }

  readonly backupReady = signal(false);

  openSettings(): void {
    this.backupReady.set(false);
    this.update(state => state, () => this.backupReady.set(true));
    this.transferMessage.set('');
    this.settingsOpen.set(true);
    this.scrollToTop();
    if (!this.staticApp && !this.disconnecting()) {
      this.accountError.set('');
      this.checkConnection();
    }
    afterNextRender(() => this.settingsHeading()?.nativeElement.focus(), { injector: this.injector });
  }

  closeSettings(): void {
    if (this.disconnecting()) return;
    this.connectionCheck?.abort();
    this.settingsOpen.set(false);
    this.scrollToTop();
    afterNextRender(() => this.settingsButton()?.nativeElement.focus(), { injector: this.injector });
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
    this.transferMessage.set('');
    this.showPrompt.set(false);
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
  }

  setDraft(field: keyof WordDraft, event: Event): void {
    this.updateDraft(field, (event.target as HTMLInputElement).value);
  }

  private updateDraft(field: keyof WordDraft, value: string): void {
    this.clearTranslation();
    this.draft.update(draft => ({ ...draft, [field]: value }));
    this.duplicate.set(null);
    this.error.set('');
    this.retryAction = undefined;
  }

  suggestTranslations(): void {
    if (!this.canTranslate()) return;
    void this.runTranslation('checking', async (english, signal) => {
      const connection = await chatGPT.status(signal);
      if (signal.aborted) return;
      if (connection.connected) {
        await this.loadTranslations(english, signal);
      } else {
        this.signInDialog()?.nativeElement.showModal();
      }
    });
  }

  continueWithChatGPT(): void {
    this.closeSignIn();
    if (!this.canTranslate()) return;
    void this.runTranslation('signing-in', async (english, signal) => {
      await chatGPT.signIn(signal);
      if (signal.aborted) return;
      await this.loadTranslations(english, signal);
    });
  }

  closeSignIn(): void {
    this.signInDialog()?.nativeElement.close();
  }

  clearTranslation(): void {
    this.translationTask?.abort();
    this.translationTask = undefined;
    this.translationPhase.set(null);
    this.translationOptions.set([]);
    this.translationError.set('');
    this.usageLimitReached.set(false);
    this.closeSignIn();
  }

  selectTranslation(option: string): void {
    this.updateDraft('ukrainian', option);
    this.ukrainianInput()?.nativeElement.focus();
  }

  async disconnectChatGPT(event: Event): Promise<void> {
    const connection = this.chatGPTConnection();
    if (this.disconnecting() || this.checkingConnection() ||
        !(connection?.connected || connection?.hasRegistration)) return;
    if (event.currentTarget === document.activeElement) this.accountStatus()?.nativeElement.focus();
    this.accountError.set('');
    this.disconnecting.set(true);
    try {
      await chatGPT.disconnect();
      this.chatGPTConnection.set({ connected: false });
    } catch (error) {
      if (chatGPTErrorCode(error) === 'REVOCATION_UNCONFIRMED') {
        this.chatGPTConnection.set({ connected: false });
        this.accountError.set('Disconnected from MyWords. ChatGPT could not confirm that access was revoked.');
      } else {
        this.accountError.set(connection.connected
          ? 'Couldn’t confirm that ChatGPT disconnected. Try again.'
          : 'Couldn’t forget the saved ChatGPT account. Try again.');
        if (this.settingsOpen()) this.checkConnection();
      }
    } finally {
      this.disconnecting.set(false);
    }
  }

  checkConnection(): void {
    this.connectionCheck?.abort();
    const check = new AbortController();
    this.connectionCheck = check;
    this.checkingConnection.set(true);
    this.chatGPTConnection.set(null);
    void chatGPT.status(check.signal).then(connection => {
      if (!check.signal.aborted) this.chatGPTConnection.set(connection);
    }).catch(() => {
      // An unavailable service leaves the account status unknown.
    }).finally(() => {
      if (!check.signal.aborted) this.checkingConnection.set(false);
    });
  }

  private async loadTranslations(english: string, signal: AbortSignal): Promise<void> {
    this.translationPhase.set('translating');
    const { options } = await chatGPT.translate(english, signal);
    if (signal.aborted) return;
    const choices = [...new Set(options.map(option => option.trim()).filter(Boolean))].slice(0, 5);
    if (choices.length === 0) {
      this.translationError.set('ChatGPT returned no translations. Try again or enter your own.');
    }
    this.translationOptions.set(choices);
  }

  private async runTranslation(phase: TranslationPhase,
    action: (english: string, signal: AbortSignal) => Promise<void>): Promise<void> {
    this.clearTranslation();
    const task = new AbortController();
    this.translationTask = task;
    this.translationPhase.set(phase);
    try {
      await action(this.draft().english.trim(), task.signal);
    } catch (error) {
      if (task.signal.aborted) return;
      const code = chatGPTErrorCode(error);
      if (code === 'SIGN_IN_REQUIRED') {
        this.translationError.set('Request suggestions to sign in to ChatGPT again.');
      } else {
        this.handleTranslationError(code);
      }
    } finally {
      if (!task.signal.aborted) {
        this.translationPhase.set(null);
        this.translationTask = undefined;
      }
    }
  }

  private handleTranslationError(code?: string): void {
    switch (code) {
      case 'SIGN_IN_CANCELLED':
      case 'SIGN_IN_CANCELED':
        this.translationError.set('ChatGPT sign-in was canceled.');
        break;
      case 'POPUP_BLOCKED':
        this.translationError.set('Allow pop-ups for MyWords, then try signing in again.');
        break;
      case 'SIGN_IN_TIMED_OUT':
        this.translationError.set('ChatGPT sign-in timed out. Try again.');
        break;
      case 'SIGN_IN_FAILED':
        this.translationError.set('Couldn’t sign in to ChatGPT. Try again.');
        break;
      case 'USAGE_LIMIT':
        this.usageLimitReached.set(true);
        this.translationError.set('You’ve reached a ChatGPT usage limit. Try again later.');
        break;
      case 'MODEL_UNAVAILABLE':
        this.translationError.set('Luna Medium isn’t available for this account. Check your ChatGPT Plus or Pro access.');
        break;
      case 'INVALID_INPUT':
        this.translationError.set('ChatGPT couldn’t translate that input. Try a shorter word or phrase.');
        break;
      default:
        this.translationError.set(navigator.onLine
          ? 'ChatGPT translation is unavailable. Try again or enter your own.'
          : 'Connect to the internet to use ChatGPT, or enter your own translation.');
    }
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
    }
  }

  private scrollToTop(): void {
    this.screen()?.nativeElement.scrollTo(0, 0);
  }
}
