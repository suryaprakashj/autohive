/**
 * Autocorrect as you type: when a word is finished (space, Enter or punctuation), a clear typo is
 * replaced by the spell checker's best suggestion ("chnge" → "change"). Ctrl+Z straight after puts
 * your word back, and that word is never corrected again. Code-like words are never touched.
 */

export interface Spell {
  misspelled(word: string): boolean;
  suggestions(word: string): string[];
}

/** Damerau–Levenshtein distance (a swap of two letters counts as one change). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** Words autocorrect never touches: names in code, ALL CAPS, digits, dots, slashes, very short words. */
export function looksLikeCode(word: string): boolean {
  if (word.length < 3) return true;
  if (/[0-9_./\\:@#$<>=`]/.test(word)) return true;
  if (word.length > 1 && word === word.toUpperCase()) return true; // MAOPX, PAL, UAT
  if (/[a-z][A-Z]/.test(word)) return true; // GetNotificationUser, camelCase
  if (/^[A-Z][a-z]+[A-Z]/.test(word)) return true;
  return false;
}

/** Is the cursor inside `backticks` or a ``` code block? */
export function insideCode(textBefore: string): boolean {
  const fences = (textBefore.match(/```/g) ?? []).length;
  if (fences % 2 === 1) return true;
  const ticks = (textBefore.replace(/```/g, '').match(/`/g) ?? []).length;
  return ticks % 2 === 1;
}

/**
 * The correction for the word just finished, or null. `before` is the text up to the end of the
 * word (not including the separator just typed).
 */
export function correction(before: string, spell: Spell, skip: Set<string>): { word: string; to: string } | null {
  const m = /([A-Za-z']+)$/.exec(before);
  if (!m) return null;
  const word = m[1].replace(/^'+|'+$/g, '');
  const start = before.length - m[1].length;
  // Part of something longer that is not a plain word (a path, a name with dots, an email).
  if (start > 0 && /[A-Za-z0-9_./\\@$-]/.test(before[start - 1])) return null;
  if (!word || looksLikeCode(word) || skip.has(word.toLowerCase()) || insideCode(before)) return null;
  if (!spell.misspelled(word)) return null;
  const best = spell.suggestions(word)[0];
  if (!best || /\s/.test(best)) return null;
  const limit = word.length <= 4 ? 1 : 2;
  if (editDistance(word.toLowerCase(), best.toLowerCase()) > limit) return null;
  // Keep a capital first letter as typed.
  const to = word[0] === word[0].toUpperCase() ? best[0].toUpperCase() + best.slice(1) : best;
  if (to === word) return null;
  return { word, to };
}

type Box = HTMLInputElement | HTMLTextAreaElement;
const TEXT_INPUTS = new Set(['text', 'search', '']);

/** Fields that hold paths, addresses or commands: no underline, no autocorrect. */
function codeField(el: Box): boolean {
  if (el instanceof HTMLInputElement && !TEXT_INPUTS.has(el.type)) return true;
  if (el.dataset.noSpell !== undefined) return true;
  const sample = `${el.value} ${el.placeholder}`;
  return /[\\/]|https?:|^\s*[A-Za-z]:|\.(exe|cmd|sln|csproj)\b|\b(dotnet|npm|git|ng) /i.test(sample);
}

/** Set React's value for a text box and let React know (so its state follows). */
function setValue(el: Box, value: string, caret: number): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.setSelectionRange(caret, caret);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function installAutocorrect(o: { spell: Spell | undefined; enabled: () => { underline: boolean; autocorrect: boolean; words: string[] }; neverAgain: (word: string) => void }): () => void {
  let last: { el: Box; at: number; word: string; to: string; value: string } | null = null;
  const onFocus = (e: FocusEvent) => {
    const el = e.target as Box;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (codeField(el)) el.spellcheck = false;
  };
  const onInput = (e: Event) => {
    const ev = e as InputEvent;
    const el = ev.target as Box;
    if (!o.spell || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    const t = o.enabled();
    if (!t.autocorrect || codeField(el)) return;
    const sep = ev.inputType === 'insertLineBreak' ? '\n' : ev.inputType === 'insertText' ? ev.data : null;
    if (!sep || !/^[\s.,;:!?)]$/.test(sep)) return;
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret - 1);
    const skip = new Set(t.words.map((w) => w.toLowerCase()));
    const c = correction(before, o.spell, skip);
    if (!c) return;
    const value = el.value;
    const start = before.length - c.word.length;
    const next = value.slice(0, start) + c.to + value.slice(before.length);
    const at = caret + (c.to.length - c.word.length);
    setValue(el, next, at);
    last = { el, at, word: c.word, to: c.to, value };
  };
  const onKey = (e: KeyboardEvent) => {
    if (!last) return;
    const undo = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z';
    if (undo && e.target === last.el && last.el.selectionStart === last.at) {
      // Put the word back as typed, and never correct it again.
      e.preventDefault();
      const caret = last.at - (last.to.length - last.word.length);
      setValue(last.el, last.value, caret);
      o.neverAgain(last.word);
      last = null;
      return;
    }
    if (!['Control', 'Meta', 'Shift'].includes(e.key)) last = null;
  };
  document.addEventListener('focusin', onFocus, true);
  document.addEventListener('input', onInput, true);
  document.addEventListener('keydown', onKey, true);
  return () => {
    document.removeEventListener('focusin', onFocus, true);
    document.removeEventListener('input', onInput, true);
    document.removeEventListener('keydown', onKey, true);
  };
}
