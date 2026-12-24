import { useEffect, useState } from "react";
import { freshAvatarSrc, useAvatarVersions } from "@/lib/avatarVersions";
import { personStyle } from "@/lib/personColor";
import { cn } from "@/lib/utils";

/** Arabic-script letters join, so two initials of a Persian name would read as a word. */
const JOINING_SCRIPT = /\p{Script=Arabic}/u;

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, JOINING_SCRIPT.test(words[0] ?? "") ? 1 : 2)
    .map((word) => [...word][0].toUpperCase())
    .join("");
}

export function Avatar({ name, person, src: givenSrc, className, onOpen }: { name: string; /** Whose picture this is. Their initials then sit on their own colour. */ person?: string; src?: string; className?: string; /** Makes the picture, when there is one, a button that opens it. */ onOpen?: () => void }) {
  // A person who changes their picture bumps its version; this swaps a mounted one.
  useAvatarVersions();
  const src = givenSrc ? freshAvatarSrc(givenSrc) : givenSrc;
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [src]);
  const initials = initialsOf(name);
  const image = <img src={src} alt="" draggable={false} className="h-full w-full rounded-[inherit] object-cover" onError={() => setImageFailed(true)} />;
  return (
    <div
      className={cn(
        "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-caption font-medium",
        person ? "raven-person raven-initials" : "bg-accent text-foreground/80",
        className,
      )}
      style={person ? personStyle(person) : undefined}
    >
      {src && !imageFailed ? (
        onOpen ? (
          <button type="button" aria-label={`Open ${name}’s picture`} onClick={onOpen} className="h-full w-full cursor-zoom-in rounded-[inherit]">
            {image}
          </button>
        ) : (
          image
        )
      ) : (
        initials || "R"
      )}
    </div>
  );
}
