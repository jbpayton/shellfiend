// Pictures that the user gives with a sentence to the Demiurge or with a message to an agent. The user adds one with
// the button, pastes one into the box, or drops one on the box. The Demiurge gets the bytes at once and gives back an
// id, and the sentence then names the ids.
import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { call } from "../api.ts";
import { toast } from "../store.ts";
import { Icon } from "../bits.tsx";

/** `url` shows the picture in this browser. It is not there for a picture of an earlier time. */
export interface PictureToGive { id: string; name: string; url?: string }
const MOST = 4, TYPES = "image/png,image/jpeg,image/gif,image/webp";

export interface PicturesToGive {
  pictures: PictureToGive[]; sending: boolean;
  add: (files: File[]) => Promise<void>; remove: (id: string) => void;
  /** The pictures for the message that goes now. The box is empty after that. */
  take: () => PictureToGive[];
  onPaste: (event: ClipboardEvent) => void; onDrop: (event: DragEvent) => void; onDragOver: (event: DragEvent) => void;
}
export function usePicturesToGive(): PicturesToGive {
  const [pictures, setPictures] = useState<PictureToGive[]>([]);
  const [sending, setSending] = useState(0);
  const has = useRef(0);
  const add = async (files: File[]): Promise<void> => {
    for (const file of files.filter((one) => one.type.startsWith("image/"))) {
      if (has.current >= MOST) { toast("bad", `One message carries ${MOST} pictures at most.`); return; }
      has.current++;
      setSending((n) => n + 1);
      try {
        const kept = await call<{ id: string; name: string }>("POST", `/api/pictures?name=${encodeURIComponent(file.name)}`, undefined, { type: file.type, data: file });
        setPictures((now) => [...now, { id: kept.id, name: kept.name, url: URL.createObjectURL(file) }]);
      } catch (error) { has.current--; toast("bad", String((error as Error).message || error)); }
      setSending((n) => n - 1);
    }
  };
  const fromThe = (list: FileList | null | undefined): File[] => [...(list ?? [])].filter((one) => one.type.startsWith("image/"));
  return {
    pictures, sending: sending > 0, add,
    remove: (id) => { has.current = Math.max(0, has.current - 1); setPictures((now) => now.filter((one) => one.id !== id)); },
    take: () => { const had = pictures; has.current = 0; setPictures([]); return had; },
    // Pasted or dropped text goes into the box as usual. Only a picture is taken here.
    onPaste: (event) => { const files = fromThe(event.clipboardData?.files); if (files.length) { event.preventDefault(); void add(files); } },
    onDrop: (event) => { const files = fromThe(event.dataTransfer?.files); if (files.length) { event.preventDefault(); void add(files); } },
    onDragOver: (event) => { if ([...(event.dataTransfer?.types ?? [])].includes("Files")) event.preventDefault(); },
  };
}

/** The button that opens the list of files, for pictures only. */
export function ButtonToAddPictures({ give, disabled }: { give: PicturesToGive; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept={TYPES} multiple hidden onChange={(event) => { void give.add([...(event.target.files ?? [])]); event.target.value = ""; }} />
      <button type="button" className="button button-ghost small icon-only" disabled={disabled} title="Add a picture. You can also paste a picture into the box, or drop one on the box." aria-label="Add a picture" onClick={() => input.current?.click()}>
        <Icon name="clip" size={13} />
      </button>
    </>
  );
}

/** The pictures that go with the next message, each with a button that removes it. With `fixed`, the pictures of a message that went. */
export function PicturesShown({ pictures, give, sending }: { pictures: PictureToGive[]; give?: PicturesToGive; sending?: boolean }) {
  if (!pictures.length && !sending) return null;
  return (
    <div className="pictures-to-give">
      {pictures.map((one) => (
        <span key={one.id} className="picture-to-give" title={one.name}>
          {one.url ? <img src={one.url} alt="" /> : <Icon name="clip" size={12} />}
          <span>{one.name}</span>
          {give && <button type="button" title={`Remove ${one.name}`} aria-label={`Remove ${one.name}`} onClick={() => give.remove(one.id)}><Icon name="x" size={10} /></button>}
        </span>
      ))}
      {sending && <span className="working">The Demiurge gets the picture</span>}
    </div>
  );
}
