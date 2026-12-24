/** Which files of a selection or a drop are music. */

const EXTENSIONS = [
  "mp3", "m4a", "m4b", "mp4", "aac", "alac", "flac", "ogg", "oga", "opus", "wav", "aif", "aiff", "wma", "ape", "wv",
  "mpc", "tta", "dsf", "caf", "mka", "webm",
];

/** For `<input accept>`; the endings help where the system does not know the type. */
export const AUDIO_ACCEPT = ["audio/*", ...EXTENSIONS.map((extension) => `.${extension}`)].join(",");

export function isAudioFile(file: File): boolean {
  // macOS puts a `._song.mp3` without music next to every file on foreign drives.
  if (file.name.startsWith(".")) return false;
  const extension = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
  return EXTENSIONS.includes(extension);
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function filesBelow(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) return [await fileOf(entry as FileSystemFileEntry)];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const files: File[] = [];
  // Every call returns only the next part of the folder, an empty one at the end.
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (part.length === 0) return files;
    for (const child of part) files.push(...(await filesBelow(child)));
  }
}

/** The files of a drop, also those in dropped folders. */
export async function droppedFiles(data: DataTransfer): Promise<File[]> {
  const files = [...data.files];
  // Only readable before the first `await`.
  const entries = [...data.items].map((item) => item.webkitGetAsEntry?.() ?? null).filter((entry) => entry !== null);
  if (!entries.some((entry) => entry.isDirectory)) return files;
  return (await Promise.all(entries.map(filesBelow))).flat();
}
