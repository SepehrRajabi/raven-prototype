import { memo, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Copy } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { copyCode, copyInlineCode, sayCopied } from "@/lib/chat/copyCode";
import { emojiOnlyCount, parseLinks, parseMessage, type Inline } from "@/lib/chat/format";
import { useHighlightedCode } from "@/lib/chat/highlight";
import { removedNestText, type MentionResolver, type MentionTarget } from "@/lib/chat/mentions";
import { lineDirection } from "@/lib/chat/timePlacement";
import { isWebAddress } from "@/lib/chat/webAddress";
import { cn } from "@/lib/utils";
import { NestGlyph, PresenceDot } from "@/shells/ravenv1/atoms";
import type { Presence } from "@/shells/ravenv1/state";

/** Opens a web address in the person's browser, never inside Raven's own window. */
export function openAddress(href: string) {
  if (!isWebAddress(href)) {
    toast({ title: "Couldn’t open the link", description: "Raven opens only web addresses (http and https).", tone: "error" });
    return;
  }
  // Not inside the desktop app (a browser preview): a new tab is the browser.
  if (!isTauri()) {
    window.open(href, "_blank", "noopener,noreferrer");
    return;
  }
  // Inside Raven a page must never open in one of its own windows, where it could pass
  // for Raven itself.
  void invoke("plugin:opener|open_url", { url: href }).catch(() => {
    toast({ title: "Couldn’t open the link", description: "Your browser didn’t respond. Copy the address and open it there.", tone: "error" });
  });
}

function onLinkClick(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  openAddress(event.currentTarget.href);
}

export interface MentionContext {
  resolve: MentionResolver;
  /** The reader, whose own name is set heavier. */
  me: string;
  onOpen?: (target: MentionTarget, id: string) => void;
}

/**
 * A 12 or 14 px face that sits in a line of text. The initial is out of the flow: in it, the
 * line would run through that small letter and the circle would hang lower than a picture.
 */
function Face({ id, name, presence, className }: { id: string; name: string; presence?: Presence; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={cn("relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-accent text-[8px] font-semibold leading-none text-foreground/80", className)} aria-hidden title={name}>
      {failed ? <bdi className="absolute inset-0 flex items-center justify-center">{Array.from(name.trim())[0]?.toUpperCase() ?? "R"}</bdi> : <img src={api.userAvatarUrl(id)} alt="" draggable={false} className="h-full w-full rounded-full object-cover" onError={() => setFailed(true)} />}
      {presence ? <PresenceDot presence={presence} className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 opacity-0 transition-opacity group-hover/mention:opacity-100" /> : null}
    </span>
  );
}

const gone = "italic text-muted-foreground";

/** A person is their face and name; a nest is a doorway holding its glyph and name. */
function Mention({ node, context }: { node: Extract<Inline, { type: "mention" }>; context?: MentionContext }) {
  if (node.target === "user") {
    const person = context?.resolve.person(node.id);
    if (!person || !context) {
      return (
        <span className={gone}>
          <span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full bg-subtle/60" />
          someone
        </span>
      );
    }
    const isMe = node.id === context.me;
    // The gap is the face's: the name is isolated and reads in its own direction, so a margin
    // at its start would fall on the far side of a Latin name in a Persian sentence.
    const inner = (
      <>
        <Face id={node.id} name={person.name} presence={person.presence} className="me-1 translate-y-[2px]" />
        <bdi className={cn("font-medium decoration-subtle underline-offset-2 group-hover/mention:underline", isMe ? "font-semibold text-foreground" : "text-foreground")}>{person.name}</bdi>
      </>
    );
    // A tinted chip, so a mention reads as a mention and not as plain text; yours is stronger.
    const chip = cn("group/mention mx-px inline rounded-chip px-1.5 py-px transition-colors", isMe ? "bg-primary/25 hover:bg-primary/35" : "bg-primary/10 hover:bg-primary/20");
    return context.onOpen ? (
      <button type="button" aria-label={`Open ${person.name}’s profile`} onClick={() => context.onOpen!(node.target, node.id)} className={cn(chip, "text-start")}>
        {inner}
      </button>
    ) : <span className={chip}>{inner}</span>;
  }

  const nest = context?.resolve.nest(node.target, node.id);
  if (!nest || !context) return <span className={gone}>{context ? removedNestText(context.resolve) : "…"}</span>;
  const live = nest.kind === "voice" && nest.people.length > 0;
  const faces = nest.people.slice(0, 3);
  const inner = (
    <>
      <NestGlyph kind={nest.kind} live={live} className={cn("h-3.5 w-3.5", live ? "text-foreground" : "text-subtle")} />
      <bdi className={cn("font-medium", nest.kind === "voice" && !live ? "text-muted-foreground" : "text-foreground")}>{nest.name}</bdi>
      {faces.length > 0 ? (
        <span className="ml-0.5 inline-flex items-center -space-x-1">
          {faces.map((person) => <Face key={person.id} id={person.id} name={person.name} className="h-3 w-3 ring-1 ring-card" />)}
        </span>
      ) : null}
      {nest.people.length > 3 ? <span className="text-caption text-muted-foreground">+{nest.people.length - 3}</span> : null}
    </>
  );
  const doorway = "mx-px inline-flex max-w-full translate-y-[3px] items-center gap-1 rounded-chip border border-subtle/50 px-1.5 align-baseline leading-5";
  return context.onOpen ? (
    <button type="button" aria-label={`Open ${nest.name}`} onClick={() => context.onOpen!(node.target, node.id)} className={cn(doorway, "transition-colors hover:border-subtle hover:bg-secondary/60")}>
      {inner}
    </button>
  ) : <span className={doorway}>{inner}</span>;
}

/**
 * Inline code copies itself when clicked. The code stays plain text in the line, not a
 * control: focusing it on mouse down would cancel a drag that starts on it, and people
 * select parts of messages across code. Keyboard and screen reader users reach the copy
 * through a hidden button just before it, and the focus ring is drawn on the code.
 */
function InlineCode({ text }: { text: string }) {
  return (
    <>
      <button type="button" aria-label={`Copy ${text}`} onClick={(event) => copyInlineCode(event, text)} className="peer sr-only" />
      <code
        dir="ltr"
        title="Copy"
        onClick={(event) => copyInlineCode(event, text)}
        className="rv-mono cursor-pointer rounded-chip bg-card px-1 py-px text-small transition-colors hover:bg-popover [.peer:focus-visible+&]:outline [.peer:focus-visible+&]:outline-2 [.peer:focus-visible+&]:outline-offset-2 [.peer:focus-visible+&]:outline-ring"
      >
        {text}
      </code>
    </>
  );
}

function renderInline(nodes: Inline[], keyPrefix = "", context?: MentionContext): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}${index}`;
    switch (node.type) {
      case "mention":
        return <Mention key={key} node={node} context={context} />;
      case "text":
        return node.text;
      case "bold":
        return <strong key={key} className="font-semibold">{renderInline(node.children, `${key}.`, context)}</strong>;
      case "italic":
        return <em key={key}>{renderInline(node.children, `${key}.`, context)}</em>;
      case "strike":
        return <s key={key}>{renderInline(node.children, `${key}.`, context)}</s>;
      case "code":
        return <InlineCode key={key} text={node.text} />;
      case "link":
        // The address is shown as written, left to right, so it reads the same in a
        // Persian sentence as in an English one.
        return (
          <a key={key} href={node.href} dir="ltr" title={node.href} onClick={onLinkClick} className="underline decoration-subtle underline-offset-2 hover:decoration-foreground">
            <bdi>{node.text}</bdi>
          </a>
        );
    }
  });
}

/**
 * A fenced block, coloured when its fence names a language the highlighter knows. Copy
 * sits in its own column beside the code, so it never covers a line and stays in place
 * while a long line scrolls sideways.
 */
function CodeBlock({ text, language }: { text: string; language?: string }) {
  const runs = useHighlightedCode(language, text);
  const copy = (event: MouseEvent<HTMLButtonElement>) => {
    // The block belongs to a message row; the click is the button's alone.
    event.stopPropagation();
    void copyCode(text).then(sayCopied);
  };
  return (
    <div dir="ltr" className="group/code my-1 flex items-start rounded-control bg-card">
      <pre dir="ltr" className="rv-mono min-w-0 flex-1 overflow-x-auto whitespace-pre py-2 pe-1 ps-2.5 text-small">
        {runs ? runs.map((run, index) => (run.className ? <span key={index} className={run.className}>{run.text}</span> : run.text)) : text}
      </pre>
      <Tooltip label="Copy">
        <button
          type="button"
          aria-label="Copy code"
          onClick={copy}
          className="m-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-subtle opacity-0 transition-[opacity,color,background-color] hover:bg-secondary hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Copy className="h-3.5 w-3.5" aria-hidden />
        </button>
      </Tooltip>
    </div>
  );
}

/**
 * The words of a message. Formatting is drawn from a parsed tree, so nothing a person
 * types is ever interpreted as markup.
 *
 * `end` stands at the far end of the last line, whichever side that is for its direction,
 * and takes a line of its own only when it does not fit. It is a float, so the browser
 * decides that with the real widths and nothing is measured.
 */
export const MessageText = memo(function MessageText({ body, className, mentions, end }: { body: string; className?: string; mentions?: MentionContext; end?: ReactNode }) {
  const blocks = useMemo(() => parseMessage(body), [body]);
  const jumbo = useMemo(() => emojiOnlyCount(body), [body]);
  // The words are drawn once; what stands at their end may change (a tick, "edited").
  const drawn = useMemo(() => blocks.map((block) => (block.type === "code" ? null : renderInline(block.children, "", mentions))), [blocks, mentions]);
  return (
    <div className={cn("raven-chat-text", jumbo > 0 && ["", "text-emoji-1", "text-emoji-2", "text-emoji-3"][jumbo], className)}>
      {blocks.map((block, index) => {
        if (block.type === "code") return <CodeBlock key={index} text={block.text} language={block.language} />;
        // The line's direction is worked out here where something stands at its end, so the
        // words in that (the time, "edited") have no say in it.
        const last = end && index === blocks.length - 1;
        return <p key={index} dir={last ? lineDirection(block.children) : "auto"} className={last ? "flow-root" : undefined}>{drawn[index]}{last ? end : null}</p>;
      })}
    </div>
  );
});

/**
 * A line that is not a message, such as a poll's question: web addresses open in the
 * browser, and nothing else is read as formatting. No preview card is drawn for them.
 */
export const LinkedText = memo(function LinkedText({ text }: { text: string }) {
  const nodes = useMemo(() => parseLinks(text), [text]);
  return <>{renderInline(nodes)}</>;
});
