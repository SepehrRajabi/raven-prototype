import { File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, type LucideIcon } from "lucide-react";
import { fileFamily, shownFileName, splitFileName, type FileFamily } from "@/lib/files/format";
import { cn } from "@/lib/utils";

const ICONS: Record<FileFamily, LucideIcon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  archive: FileArchive,
  code: FileCode,
  sheet: FileSpreadsheet,
  text: FileText,
  other: File,
};

/** A picture of what a file calls itself. Only a hint: a name can say anything. */
export function FileIcon({ name, className }: { name: string | undefined; className?: string }) {
  const Icon = ICONS[fileFamily(name)];
  return <Icon className={cn("shrink-0 text-muted-foreground", className)} aria-hidden />;
}

/**
 * A file's name on one line. A long one is cut in the middle, so its extension is always
 * there to read. The name is someone else's text: it keeps its own direction and cannot
 * reorder what is around it.
 */
export function FileName({ name, className }: { name: string | undefined; className?: string }) {
  const { stem, extension } = splitFileName(name);
  return (
    <bdi className={cn("flex w-fit min-w-0 max-w-full", className)} title={shownFileName(name)}>
      <span className="truncate whitespace-pre">{stem}</span>
      {extension ? <span className="shrink-0">{extension}</span> : null}
    </bdi>
  );
}
