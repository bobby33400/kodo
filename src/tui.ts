/**
 * Full-screen interface. This file holds the state and what happens (sending,
 * asking, searching, quitting); the parts live in src/tui/:
 *
 *   keys.ts          what every key does
 *   mouse.ts         marking and copying text
 *   input.ts         text in the input box: editing, history, long pastes
 *   conversation.ts  which part of the transcript is visible
 *   search.ts        Ctrl+F
 *   aside.ts         /btw
 *   view.ts          drawing: input box, menu, status bar
 *   sidebar.ts       drawing: what is worked on, what changed, where requests go
 *   steps.ts         drawing: tasks by phase
 *   panels.ts        drawing: start screen, gauges
 *   terminal.ts      full screen on and off, drawing only what changed
 *
 * Members without "private" are there for these files only; everyone else uses
 * start(), begin() and stop().
 */
import { count, tr } from "./i18n.ts";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import type { AskInfo } from "./agent.ts";
import type { App } from "./app.ts";
import { clipboardImage, clipboardProgram, editText, editorCommand } from "./external.ts";
import type { Suggestion } from "./menu.ts";
import { loadPrefs, savePrefs } from "./prefs.ts";
import { clean, cleanLine } from "./safety.ts";
import { stripAnsi } from "./text.ts";
import { setTerminalBackground } from "./theme.ts";
import { markMatches } from "./transcript.ts";
import { accent, c, setSink, terminalSink, theme } from "./ui.ts";
import { SideQuestion } from "./tui/aside.ts";
import { ConversationView } from "./tui/conversation.ts";
import { InputBox } from "./tui/input.ts";
import { handleKey, type Key } from "./tui/keys.ts";
import { Mouse } from "./tui/mouse.ts";
import { welcome } from "./tui/panels.ts";
import { Search } from "./tui/search.ts";
import { SIDEBAR_FROM, sidebar, sidebarWidth } from "./tui/sidebar.ts";
import { currentSteps, stepPanel } from "./tui/steps.ts";
import { FG0, fg } from "./tui/style.ts";
import { InputSorter, Terminal } from "./tui/terminal.ts";
import { MAX_CHOICES, MAX_INPUT_ROWS, inputBox, spinSign, statusBar, withMenu } from "./tui/view.ts";

/** An open question, answered in the input box. */
type Question = AskInfo & {
  /** which answer is highlighted, -1 = none */
  selected: number;
  resolve: (answer: string) => void;
};

/** a second Ctrl+C within this time quits */
const QUIT_MS = 3000;
/** how long a note stays in the status bar */
const NOTE_MS = 4000;
/** nobody can read a question and decide faster than this */
const UNSEEN_MS = 300;

export class Tui {
  readonly app: App;
  readonly terminal = new Terminal();
  readonly conversation = new ConversationView();
  readonly input: InputBox;
  readonly mouse = new Mouse(this);

  /** the "/" or "@" menu; `from` = where the text it completes begins */
  menu: { items: Suggestion[]; from: number; selected: number } | null = null;
  /** the menu stays closed for this text (after Esc) */
  private menuDismissedFor: string | null = null;

  question: Question | null = null;
  search: Search | null = null;
  aside: SideQuestion | null = null;
  /** the user's text while a question or the search uses the input box */
  setAside = "";
  /** the user was in the middle of a sentence when the question appeared */
  typingOn = false;
  /** the question has just appeared while keys were being pressed: until then they cannot be meant for it */
  unseenUntil = 0;
  private answeredAt = 0;
  /** text pasted so far, null = no paste going on */
  pasting: string | null = null;

  /** messages written while the model works */
  queue: string[] = [];
  /** a message or command is being handled */
  processing = false;

  /** short note in the status bar until the next key, see note() */
  hint = "";
  /** what the agent is doing, for the status bar */
  activityText = "";
  busySince = 0;
  private wasBusy = false;
  /** how long the last answer took, in ms */
  lastTook = 0;
  /** frame of the spinning sign */
  spinner = 0;

  /** what the user has chosen with Ctrl+B or /sidebar */
  private sidebarSetting = loadPrefs().sidebar ?? "auto";
  /** there was a job in this conversation: from then on the sidebar stays, so the text does not jump back and forth */
  private jobSeen = false;
  /** width of the main column when it was last drawn */
  private drawnWidth = 0;

  lastKeyAt = 0;
  lastEsc = 0;
  /** time of the first Ctrl+C of two that quit kodo */
  quitArmed = 0;
  /** is the window in front? null = the terminal does not tell */
  private focused: boolean | null = null;

  /** the user's own editor has the terminal */
  private away = false;
  private stopped = false;
  private done!: () => void;
  private spinnerTimer: NodeJS.Timeout | null = null;
  private renderTimer: NodeJS.Timeout | null = null;
  private resizeTimer: NodeJS.Timeout | null = null;

  /** Node turns the raw input into key presses */
  private keyStream = new PassThrough();
  private sorter = new InputSorter({
    background: (reply) => {
      if (setTerminalBackground(reply)) {
        this.terminal.forget();
        this.scheduleRender();
      }
    },
    focus: (on) => (this.focused = on),
    mouse: (button, at, down) => this.mouse.handle(button, at, down),
  });

  constructor(app: App, history: string[]) {
    this.app = app;
    this.input = new InputBox(history);
  }

  get transcript() {
    return this.conversation.transcript;
  }

  // ---------------------------------------------------------------- start and stop

  /** Run until the user exits. */
  start(): Promise<void> {
    // warnings of Node and libraries would end up in the middle of the screen
    process.removeAllListeners("warning");
    this.connect();
    this.terminal.open();
    this.listen();
    emitKeypressEvents(this.keyStream);
    this.keyStream.on("keypress", (text: string | undefined, key: Key) => this.onKey(text, key ?? {}));
    process.stdout.on("resize", this.onResize);
    process.on("exit", Terminal.close);
    this.render();
    return new Promise((resolve) => (this.done = resolve));
  }

  /** Let the app and the agent use this interface for output and questions. */
  private connect() {
    const { app, transcript } = this;
    setSink(transcript);
    transcript.onChange = () => this.scheduleRender();
    transcript.onActivity = (text) => {
      this.activityText = text;
      this.scheduleRender();
    };
    app.onChange = () => {
      this.updateSpinner();
      this.scheduleRender();
    };
    app.onExit = () => this.stop();
    app.agent.opts.ask = (_text, info) => this.ask(info);
    app.printStatus = false;
    app.takeWaiting = () => this.takeWaiting();
    app.onEditInput = (text) => this.setInput(this.input.collapse(text));
    app.onSidebar = () => {
      this.sidebarSetting = loadPrefs().sidebar ?? "auto";
      this.scheduleRender();
    };
  }

  private onData = (data: Buffer) => this.handleData(data);

  handleData(data: Buffer) {
    const keys = this.sorter.keys(data);
    if (keys) this.keyStream.write(keys);
  }

  private listen() {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", this.onData);
  }

  private stopListening() {
    process.stdin.off("data", this.onData);
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }

  /** Start something as if the user had typed it (first start: /setup). */
  begin(command: string) {
    void this.process(command);
  }

  /** Leave full screen and give the terminal back. */
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.spinnerTimer) clearInterval(this.spinnerTimer);
    if (this.renderTimer) clearTimeout(this.renderTimer);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.mouse.stopEdge();
    process.stdout.off("resize", this.onResize);
    process.off("exit", Terminal.close);
    Terminal.close();
    this.stopListening();
    setSink(terminalSink);
    this.done();
  }

  private onResize = () => {
    this.mouse.clear();
    this.redrawAll();
    // terminals move or re-wrap old rows while the window is dragged, some of them late: draw once more when it is quiet
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => this.redrawAll(), 120);
  };

  private redrawAll() {
    this.terminal.wipe();
    this.scheduleRender();
  }

  /** A fault in one key must not take the conversation with it. */
  onKey(text: string | undefined, key: Key) {
    try {
      handleKey(this, text, key);
    } catch (e) {
      this.transcript.section("plain");
      this.transcript.write(c.red(tr`\n✖ Interner Fehler, bitte melden: ${(e as Error).message}\n`));
    }
  }

  /** Ctrl+C: ends whatever is going on; with nothing going on it clears the input, then quits. */
  interrupt() {
    if (this.search) return this.endSearch();
    if (this.aside && !this.question) return this.closeAside();
    if (this.question && !this.app.busy) return this.answerQuestion("");
    if (this.app.busy) return this.abort();
    if (this.input.text) {
      this.input.history.unshift(this.input.text); // ↑ brings the draft back
      return this.setInput("");
    }
    this.quit();
  }

  /** With a conversation on screen, quitting takes a second key press. */
  quit() {
    if (!this.app.agent.messages.length || this.quitPending) return this.stop();
    this.quitArmed = Date.now();
    this.scheduleRender();
    setTimeout(() => this.scheduleRender(), QUIT_MS + 50).unref();
  }

  get quitPending() {
    return Date.now() - this.quitArmed < QUIT_MS;
  }

  // ---------------------------------------------------------------- sending messages

  /** Enter: answer the open question, or send the message. */
  submit() {
    if (this.question) return this.submitAnswer(this.question);
    const { text } = this.input;
    if (!text.trim()) return;
    this.input.history.unshift(text);
    this.setInput("");

    const sideQuestion = text.match(/^\s*\/btw\s+(\S[\s\S]*)$/)?.[1];
    if (sideQuestion) return this.askAside(this.input.expand(sideQuestion.trim()));
    if (/^\s*\/(clear|new)\b/.test(text)) this.closeAside();

    this.conversation.scroll = 0;
    if (!this.processing) return void this.process(text);
    this.queue.push(text);
    this.scheduleRender();
  }

  /** Handle an input, then everything that was written in the meantime. */
  async process(text: string) {
    this.processing = true;
    let next: string | undefined = text;
    while (next !== undefined && !this.stopped) {
      this.busySince = 0;
      this.app.agent.nextMark = this.transcript.end;
      this.echo(next);
      await this.app.handleInput(this.input.expand(next));
      next = this.queue.shift();
    }
    this.processing = false;
    if (this.busySince) this.notify(tr`kodo ist fertig`, 5000);
    this.busySince = 0;
    this.scheduleRender();
  }

  /** The next message for the model while it works. Commands wait until it is done. */
  private takeWaiting(): string | undefined {
    const text = this.queue[0];
    if (text === undefined || /^\s*[/!]/.test(text)) return undefined;
    this.queue.shift();
    this.app.agent.nextMark = this.transcript.end;
    this.echo(text);
    return this.input.expand(text);
  }

  /** Show in the conversation what the user entered. */
  private echo(text: string) {
    const t = clean(text.trim()); // pasted text can contain anything
    const T = this.transcript;
    if (stripAnsi(T.lines.at(-1)!) !== "") T.write("\n");
    if (t.startsWith("/") || t.startsWith("!")) {
      const [sign, shown] = t.startsWith("/") ? ["❯", c.cyan(t)] : ["$", c.bold(t.slice(1).trim())];
      T.section("plain");
      T.write(`${fg(theme.faint)}${sign}${FG0} ${shown}\n`);
      return;
    }
    T.section("user");
    T.write(`\n${t}\n\n`);
    T.section("plain");
  }

  /** Stop the model. Messages that were waiting go back into the input box instead of getting lost. */
  abort() {
    if (this.question) this.answerQuestion("n");
    const waiting = this.queue.length;
    if (waiting) {
      this.setInput([...this.queue, this.input.text].filter((t) => t.trim()).join("\n\n"));
      this.transcript.section("plain");
      this.transcript.write(c.gray(tr`\n↶ ${count(waiting, tr`wartende Nachricht`, tr`wartende Nachrichten`)} zurück im Eingabefeld\n`));
    }
    this.queue = [];
    this.app.abort();
    this.scheduleRender();
  }

  askAside(question: string) {
    this.aside?.cancel();
    this.aside = new SideQuestion(this, question);
    this.scheduleRender();
    void this.aside.run();
  }

  closeAside() {
    this.aside?.cancel();
    this.aside = null;
    this.scheduleRender();
  }

  // ---------------------------------------------------------------- questions to the user

  /**
   * Question from the agent or a command, answered in the input box. Whatever
   * the user was typing is set aside and comes back afterwards; keys from a
   * sentence still being typed go there too, so they can never answer it
   * (see stillTyping() in tui/keys.ts).
   */
  private ask(info: AskInfo): Promise<string> {
    return new Promise((resolve) => {
      this.endSearch(false);
      this.question = { ...info, selected: -1, resolve };
      this.setAside = this.input.text;
      if (info.kind !== "input") this.notify(`kodo: ${info.label}`, 0);
      // kodo's own questions follow a key press of the user: what comes next is the answer
      const keysRecently = info.kind !== "input" && Date.now() - this.lastKeyAt < 1200;
      this.typingOn = keysRecently && !!this.setAside && this.lastKeyAt > this.answeredAt;
      this.unseenUntil = keysRecently ? Date.now() + UNSEEN_MS : 0;
      this.setInput(info.initial ?? "");
      this.scheduleRender();
    });
  }

  /** Close the question with this answer ("" = cancelled). */
  answerQuestion(answer: string) {
    const q = this.question!;
    this.question = null;
    this.answeredAt = Date.now();
    this.setInput(this.setAside);
    this.setAside = "";
    q.resolve(answer);
  }

  private submitAnswer(q: Question) {
    const { text } = this.input;
    const typed = text.trim();
    const choice = this.choices[q.selected];
    // Enter only counts after choosing or typing an answer
    if (!typed && !choice) return;
    const shown = q.secret ? "••••••••" : (choice ?? q.options.find((o) => o.key === typed))?.text ?? typed;
    this.transcript.write(c.gray(q.kind === "input" ? `${q.label}  ${shown}\n` : `  ↳ ${shown}\n`));
    this.answerQuestion(choice ? choice.key : this.input.expand(text));
  }

  /** Answers of the open question that match what is typed. */
  get choices() {
    const q = this.question;
    if (!q) return [];
    const typed = q.filter ? this.input.text.trim().toLowerCase() : "";
    return typed ? q.options.filter((o) => o.text.toLowerCase().includes(typed)) : q.options;
  }

  /** Short note in the status bar. It goes away with the next key or by itself, so it does not hide for long what kodo is doing. */
  note(text: string, ms = NOTE_MS) {
    this.hint = text;
    this.scheduleRender();
    setTimeout(() => {
      if (this.hint !== text) return;
      this.hint = "";
      this.scheduleRender();
    }, ms).unref();
  }

  /** Bell and, where the terminal supports it, a desktop notification – only when nobody is looking. */
  private notify(text: string, after: number) {
    if (loadPrefs().notify === false || this.focused === true) return;
    // terminals that do not report focus: only after a while without a key press
    if (this.focused === null && Date.now() - this.lastKeyAt < 10_000) return;
    if (after && Date.now() - this.busySince < after) return;
    process.stdout.write(`\x07\x1b]9;${cleanLine(text)}\x07`);
  }

  // ---------------------------------------------------------------- input box

  setInput(text: string) {
    this.input.set(text);
    this.afterEdit();
  }

  insert(text: string) {
    this.input.insert(text);
    this.afterEdit();
  }

  /** Everything that depends on the text in the input box. */
  afterEdit() {
    this.input.edited();
    if (this.question) this.question.selected = this.preselect(this.question);
    this.search?.update();
    this.updateMenu();
    this.scheduleRender();
  }

  /** While filtering: the exact name if there is one, otherwise the first match. Without filter nothing. */
  private preselect(q: Question): number {
    if (!q.filter || !this.input.text || !this.choices.length) return -1;
    return Math.max(0, this.choices.findIndex((o) => o.key === this.input.text.trim()));
  }

  /** Open, update or close the "/" and "@" menu for the text in the input box. */
  private updateMenu() {
    const { text, cursor } = this.input;
    if (this.question || this.search || cursor !== text.length || text === this.menuDismissedFor) {
      this.menu = null;
      return;
    }
    this.menuDismissedFor = null;
    const found = this.app.suggestions(text);
    if (!found?.items.length) {
      this.menu = null;
      return;
    }
    // keep the selected entry while typing
    const before = this.menu?.items[this.menu.selected]?.value;
    const same = found.items.findIndex((i) => i.value === before);
    this.menu = { ...found, selected: Math.max(0, same) };
  }

  acceptMenu(viaEnter: boolean) {
    const m = this.menu!;
    const item = m.items[m.selected]!;
    const space = item.submit || item.value.endsWith("/") ? "" : " ";
    this.menu = null;
    this.setInput(this.input.text.slice(0, m.from) + item.value + space);
    if (viaEnter && item.submit) this.submit();
  }

  /** Close the menu; it stays closed until the text changes. */
  dismissMenu() {
    this.menuDismissedFor = this.input.text;
    this.menu = null;
    this.scheduleRender();
  }

  /** Ctrl+G: write the message in the user's own editor. */
  async openEditor() {
    if (this.question?.secret || this.search) return;
    this.away = true;
    this.stopListening();
    Terminal.close();
    const text = await editText(this.input.expand(this.input.text)).catch(() => null);
    this.away = false;
    this.terminal.open();
    this.listen();
    this.terminal.forget();
    if (text !== null) return this.setInput(this.input.collapse(text));
    this.transcript.write(c.red(tr`\n✖ Der Editor "${editorCommand()}" ließ sich nicht starten oder wurde mit Fehler beendet. Festlegen mit: export EDITOR=…\n`));
    this.scheduleRender();
  }

  /** Ctrl+V: attach the picture in the clipboard (text is pasted by the terminal itself). */
  async pasteImage() {
    const file = await clipboardImage();
    if (file) return this.insert(this.pictureToken(file));
    this.note(clipboardProgram()?.installed ? tr`In der Zwischenablage ist kein Bild` : tr`An Bilder in der Zwischenablage kommt kodo hier nicht heran · /doctor`);
  }

  /** Placeholder in the text that stands for a picture. */
  pictureToken(file: string): string {
    const token = tr`[Bild ${this.app.pictures.size + 1}: ${file.split("/").at(-1)!}]`;
    this.app.pictures.set(token, file);
    return token;
  }

  // ---------------------------------------------------------------- search and scrolling

  startSearch() {
    if (this.question || this.transcript.empty) return;
    this.setAside = this.input.text;
    this.search = new Search(this);
    this.setInput("");
  }

  /** `restored` = false: the text stays set aside because a question takes over the input box. */
  endSearch(restored = true) {
    if (!this.search) return;
    this.search = null;
    this.setInput(this.setAside);
    if (restored) this.setAside = "";
  }

  scrollBy(rows: number) {
    this.conversation.scrollBy(rows, this.viewportHeight());
    this.scheduleRender();
  }

  scrollToEnd() {
    this.scrollBy(-this.conversation.scroll);
  }

  scrollTo(line: number, offset: number) {
    this.conversation.scrollTo(line, offset, this.mainWidth, this.viewportHeight(), this.accent);
    this.scheduleRender();
  }

  /** Previous or next message the user wrote. */
  jumpToMessage(dir: -1 | 1) {
    const line = this.conversation.neighborMessage(dir, this.mainWidth, this.viewportHeight(), this.accent);
    if (line !== null) this.scrollTo(line, 0);
    else if (dir > 0) this.scrollToEnd();
  }

  // ---------------------------------------------------------------- sizes

  get cols() {
    return process.stdout.columns || 80;
  }

  get rows() {
    return process.stdout.rows || 24;
  }

  get hasSidebar(): boolean {
    if (this.sidebarSetting === "off") return false;
    if (this.sidebarSetting === "on") return this.cols >= SIDEBAR_FROM.wanted;
    return this.cols >= (this.jobSeen ? SIDEBAR_FROM.job : SIDEBAR_FROM.always);
  }

  /** Ctrl+B. The choice is kept for the next start. */
  toggleSidebar() {
    if (this.hasSidebar) {
      this.setSidebar("off");
      this.note(tr`Seitenleiste aus · ⌃B zeigt sie wieder`);
    } else if (this.cols < SIDEBAR_FROM.wanted) this.note(tr`Die Seitenleiste braucht mindestens ${SIDEBAR_FROM.wanted} Spalten, das Fenster hat ${this.cols}`);
    else {
      // "auto" is enough where it shows the sidebar anyway
      this.setSidebar("auto");
      if (!this.hasSidebar) this.setSidebar("on");
    }
    this.scheduleRender();
  }

  private setSidebar(setting: "auto" | "on" | "off") {
    this.sidebarSetting = setting;
    savePrefs({ sidebar: setting });
  }

  /** Open the sidebar when a job begins, and forget it when the conversation is cleared. */
  private followJob() {
    const { agent, busy } = this.app;
    if (agent.tasks.length || agent.progress.hasChanges) this.jobSeen = true;
    else if (!agent.messages.length && !busy) this.jobSeen = false;
    // places on screen mean something else now
    if (this.mainWidth !== this.drawnWidth) this.mouse.clear();
    this.drawnWidth = this.mainWidth;
  }

  /** width of the main column (conversation, input, status) */
  get mainWidth() {
    return this.hasSidebar ? this.cols - sidebarWidth(this.cols) : this.cols;
  }

  /** color of the current mode */
  get accent() {
    return accent(this.app.agent.mode);
  }

  /** The input text wrapped for the box: "│ › " + text + " │". */
  inputLayout() {
    return this.input.layout(Math.max(10, this.mainWidth - 6), !!this.question?.secret);
  }

  /** rows of the input box between its borders: answers to choose from, then the text */
  private get boxRows() {
    return Math.min(MAX_CHOICES, this.choices.length) + Math.min(MAX_INPUT_ROWS, this.inputLayout().rows.length);
  }

  /** What stands between conversation and input box: side question or tasks. */
  private panel(): string[] {
    // the conversation keeps at least three rows
    const room = Math.min(Math.floor(this.rows / 2), this.rows - this.boxRows - 6);
    const aside = this.aside?.rows(this.mainWidth, room, this.accent) ?? [];
    if (aside.length || this.hasSidebar || this.question) return aside;
    const steps = currentSteps(this.app.agent, this.app.busy);
    return stepPanel(steps, this.mainWidth, this.rows, spinSign(this), this.cols >= SIDEBAR_FROM.wanted);
  }

  /** rows left for the conversation: screen minus panel, input box (two borders) and status bar */
  viewportHeight() {
    return Math.max(3, this.rows - this.boxRows - this.panel().length - 3);
  }

  // ---------------------------------------------------------------- drawing

  private updateSpinner() {
    const { busy } = this.app;
    if (busy && !this.busySince) this.busySince = Date.now();
    if (!busy && this.wasBusy) this.lastTook = Date.now() - this.busySince;
    this.wasBusy = busy;
    if (busy && !this.spinnerTimer) {
      this.spinnerTimer = setInterval(() => {
        this.spinner++;
        this.scheduleRender();
      }, 90);
    } else if (!busy && this.spinnerTimer) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = null;
    }
  }

  /** Draw soon; many changes at once cause a single drawing. */
  scheduleRender() {
    if (this.renderTimer || this.stopped) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.render();
    }, 16);
  }

  /** From top to bottom: conversation, panel, input box, status bar; the sidebar on the right. */
  render() {
    if (this.stopped || this.away) return;
    this.followJob();
    const { rows, cols, mainWidth: width, app } = this;
    const layout = this.inputLayout();
    const inputRows = Math.min(MAX_INPUT_ROWS, layout.rows.length);
    // the row with the cursor is always visible
    const inputTop = Math.max(0, Math.min(layout.cursorRow - inputRows + 1, layout.rows.length - inputRows));
    const height = this.viewportHeight();
    const panel = this.panel();

    const { view, spots } = this.conversationRows(width, height);
    const main = [...withMenu(this, view, width), ...panel, ...inputBox(this, layout, inputTop, inputRows, width), statusBar(this, width)];
    // too little height for everything: the input box at the bottom stays
    const cut = Math.max(0, main.length - rows);
    const inputY = height + panel.length + 1 + (this.boxRows - inputRows) - cut;

    this.mouse.map = { height: Math.max(0, height - cut), width, spots: spots.slice(cut), inputY, inputTop, inputRows };
    this.terminal.draw({
      main: main.slice(cut),
      side: this.hasSidebar ? sidebar({ agent: app.agent, root: app.root, width: cols - width, height: rows, busy: app.busy, spin: spinSign(this) }) : null,
      rows,
      cols,
      mainWidth: width,
      cursor: { x: 4 + layout.cursorCol, y: Math.max(0, inputY + layout.cursorRow - inputTop) },
      mark: (row, line, side) => this.mouse.markScreen(row, line, side),
    });
  }

  /** The visible part of the conversation with everything marked in it, or the start screen. */
  private conversationRows(width: number, height: number) {
    if (this.transcript.empty) {
      this.conversation.total = 0;
      return { view: welcome(this.app.agent, this.app.root, width, height), spots: [] };
    }
    const { rows, spots } = this.conversation.visible(width, height, this.accent);
    const found = this.search ? this.input.text : "";
    const view = rows.map((r, y) => {
      const row = this.mouse.markText(r, spots[y]);
      return found ? markMatches(row, found) : row;
    });
    return { view, spots };
  }
}
