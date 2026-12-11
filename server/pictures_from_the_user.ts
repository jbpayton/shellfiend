// Pictures that the user gives to the Demiurge or to an agent.
//
// The user attaches a picture to a sentence: a screenshot of a page that looks wrong, a drawing of a layout, a photo of
// a whiteboard. The cockpit sends the bytes here first, and the Demiurge keeps them in its data folder and gives back
// an id. The sentence then names the ids.
//
// - A sentence to the Demiurge: the model of the Demiurge gets the pictures with the sentence. If its endpoint does not
//   take pictures, a model that does (see an_agent_looks_at_a_picture.ts) says what is in them, and the Demiurge reads
//   that. A spawn or a tell that the Demiurge proposes from such a sentence carries the pictures on to the agent.
// - A message to an agent: the file is put into the workcell, in the folder `pictures_from_the_user`, and the message
//   says where it is. The conversation of an agent is text, so the agent asks about the picture with picture.look.
//
// The type of a picture is read from its bytes. Only the newest pictures are kept.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, emit, get, list, put, remove } from "./store.ts";
import { dockerOk, execIn } from "./docker.ts";
import { machines } from "./registry.ts";
import { workFolderOf } from "./machines.ts";
import { MOST_BYTES_OF_A_PICTURE, typeOfAPicture } from "./an_agent_looks_at_a_picture.ts";
import type { Cell } from "./types.ts";

export interface PictureFromTheUser { id: string; name: string; type: string; bytes: number; at: string }
const KIND = "picture_from_the_user", FOLDER = join(DATA_DIR, "pictures_from_the_user");
/** The folder in a workcell that gets the pictures. */
export const FOLDER_IN_A_WORKCELL = "pictures_from_the_user";
/** The Demiurge keeps this many pictures. An older one is removed when a new one comes. */
const PICTURES_KEPT = 200;
/** One sentence carries this many pictures at most. */
export const MOST_PICTURES_WITH_ONE_SENTENCE = 4;
const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

const fileOf = (id: string): string => join(FOLDER, id);

/** Keep a picture that the user gave. Throws with words for the user when the bytes are not a picture. */
export function keepAPictureFromTheUser(bytes: Buffer, name: string): PictureFromTheUser {
  if (bytes.length > MOST_BYTES_OF_A_PICTURE) throw new Error(`The picture has ${bytes.length} bytes, and a picture can have ${MOST_BYTES_OF_A_PICTURE} at most. Make it smaller.`);
  const type = typeOfAPicture(bytes);
  if (!type) throw new Error("This file is not a PNG, JPEG, GIF or WebP picture.");
  // The name is shown and becomes a part of a file name in a workcell: letters, digits, "-", "_" and "." only.
  const stem = name.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "picture";
  const picture: PictureFromTheUser = { id: `pic_${randomBytes(5).toString("hex")}`, name: `${stem}.${EXTENSION[type]}`, type, bytes: bytes.length, at: new Date().toISOString() };
  mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(picture.id), bytes, { mode: 0o600 });
  put(KIND, picture.id, picture);
  const all = list<PictureFromTheUser>(KIND).sort((a, b) => b.at.localeCompare(a.at));
  for (const old of all.slice(PICTURES_KEPT)) { remove(KIND, old.id); rmSync(fileOf(old.id), { force: true }); }
  return picture;
}

/** The pictures with these ids that the Demiurge still has, in the sequence given, each one time. */
export function picturesFromTheUser(ids: unknown): PictureFromTheUser[] {
  const asked = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, MOST_PICTURES_WITH_ONE_SENTENCE);
  return asked.map((id) => (/^pic_[0-9a-f]{10}$/.test(id) ? get<PictureFromTheUser>(KIND, id) : null)).filter((one): one is PictureFromTheUser => !!one && existsSync(fileOf(one.id)));
}
export const bytesOfAPictureFromTheUser = (picture: PictureFromTheUser): Buffer => readFileSync(fileOf(picture.id));

/** The name of the file that a picture gets in a workcell. The end of the id is in it, so that two pictures with one name stay two files. */
const nameInAWorkcell = (picture: PictureFromTheUser): string => picture.name.replace(/(\.[a-z]+)$/, `-${picture.id.slice(-4)}$1`);
export const pathsInAWorkcell = (pictures: PictureFromTheUser[]): string[] => pictures.map((picture) => `${FOLDER_IN_A_WORKCELL}/${nameInAWorkcell(picture)}`);

/** What an agent is told about pictures that the user gave it. */
export function aboutPicturesFromTheUser(pictures: PictureFromTheUser[], withWhat = "with this message"): string {
  if (!pictures.length) return "";
  const paths = pathsInAWorkcell(pictures);
  return `[The user gave you ${paths.length === 1 ? "a picture" : `${paths.length} pictures`} ${withWhat}: ${paths.join(", ")} in your work folder. To see ${paths.length === 1 ? "it" : "one"}, ask about it: sf call picture.look path=${paths[0]} question="<what you want to know>"]`;
}

/** Put pictures of the user into the work folder of an agent, as files of its Unix user. */
export async function putPicturesInTheWorkcell(cell: Cell, pictures: PictureFromTheUser[]): Promise<string[]> {
  if (!pictures.length) return [];
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") throw new Error(`The machine of ${cell.name} is not running, so it cannot get a picture.`);
  const folder = `${workFolderOf(cell)}/${FOLDER_IN_A_WORKCELL}`;
  for (const picture of pictures) {
    const arrives = `/tmp/${picture.id}`, to = `${folder}/${nameInAWorkcell(picture)}`;
    await dockerOk(["cp", fileOf(picture.id), `${machine.container}:${arrives}`]);
    // As root: the copy arrives as a file of root. The folder and the file become those of the agent.
    const put = await execIn(machine.container, ["bash", "-c", 'install -d -o "$1" -g "$1" "$2" && install -o "$1" -g "$1" -m 0644 "$3" "$4"; code=$?; rm -f "$3"; exit $code', "put", cell.unix_user, folder, arrives, to], { timeout_ms: 30_000 });
    if (put.code !== 0) throw new Error(`The picture ${picture.name} did not get into the workcell of ${cell.name}: ${put.output.trim().slice(0, 200)}`);
  }
  emit("picture.given", `The user gave ${cell.name} ${pictures.length === 1 ? `the picture ${pictures[0].name}` : `${pictures.length} pictures`}`, { machine_id: cell.machine_id, cell_id: cell.id }, { pictures: pictures.map((picture) => picture.id), paths: pathsInAWorkcell(pictures) });
  return pathsInAWorkcell(pictures);
}
