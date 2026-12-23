// Copying code from a message: the Copy button on a fenced block, and a click on inline code.
import { toast } from "@/components/ui/toast";

/** The part of `navigator.clipboard` copying code needs. */
export interface TextClipboard {
  writeText(text: string): Promise<void>;
}

/**
 * Puts code on the clipboard exactly as it was written. Resolves false when there is no
 * clipboard (an insecure page) or the write is refused, so the caller can say so instead
 * of throwing.
 */
export function copyCode(text: string, clipboard: TextClipboard | null = globalThis.navigator?.clipboard ?? null): Promise<boolean> {
  return Promise.resolve()
    .then(() => {
      if (!clipboard) throw new Error("No clipboard");
      return clipboard.writeText(text);
    })
    .then(() => true, () => false);
}

/** The same words as the other copy actions, so copying reads the same everywhere. */
export function sayCopied(copied: boolean) {
  if (copied) toast({ title: "Copied" });
  else toast({ title: "Couldn’t copy", description: "Select the text and copy it instead.", tone: "error" });
}

export interface InlineCopyDeps {
  /** Puts the text on the clipboard and resolves whether it did. */
  copy: (text: string) => Promise<boolean>;
  /** The text currently selected on the page, empty when nothing is. */
  selectedText: () => string;
  /** Tells the person whether it worked. */
  report: (copied: boolean) => void;
}

const defaultDeps: InlineCopyDeps = {
  copy: (text) => copyCode(text),
  selectedText: () => window.getSelection()?.toString() ?? "",
  report: sayCopied,
};

/**
 * Copies inline code on a click, unless the click ends a text selection: a drag that
 * started or ended on the code, or a double or triple click that picks words. Those are
 * people selecting part of a message, so the selection is left alone and nothing is
 * copied. A click from the keyboard or a screen reader (`detail` 0) always copies.
 * Returns whether it copied.
 */
export function copyInlineCode(
  event: { detail: number; stopPropagation: () => void },
  text: string,
  deps: InlineCopyDeps = defaultDeps,
): boolean {
  // The click is the code's own: it never reaches the message row around it.
  event.stopPropagation();
  if (event.detail > 1) return false;
  if (event.detail === 1 && deps.selectedText() !== "") return false;
  void deps.copy(text).then(deps.report);
  return true;
}
