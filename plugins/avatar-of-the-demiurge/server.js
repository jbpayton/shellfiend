// Avatar of the Demiurge: the server part. It keeps the settings and gives the cockpit part the file of the model.
// All that moves is in cockpit.js.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
// With no file given: "avatar.vrm" in the folder of the plugin.
const DEFAULTS = { avatar_file: "", voice: "", speaks: true };

export default function start(host) {
  const settings = () => host.settings(DEFAULTS);
  const fileOfTheAvatar = () => {
    const given = String(settings().avatar_file || "").trim().replace(/^~(?=\/)/, homedir());
    return given || join(HERE, "avatar.vrm");
  };
  host.file("avatar", fileOfTheAvatar);
  host.route("GET", "settings", () => ({ ...settings(), file_in_use: fileOfTheAvatar(), file_is_there: existsSync(fileOfTheAvatar()) }));
  host.route("POST", "settings", ({ body }) => {
    const next = { ...settings() };
    if (typeof body.avatar_file === "string") {
      const path = body.avatar_file.trim().replace(/^~(?=\/)/, homedir());
      if (path && !existsSync(path)) throw new Error(`there is no file ${path}`);
      if (path && !/\.(vrm|glb)$/i.test(path)) throw new Error("the file of an avatar is a .vrm file");
      next.avatar_file = body.avatar_file.trim();
    }
    if (typeof body.voice === "string") next.voice = body.voice.trim().slice(0, 80);
    if (typeof body.speaks === "boolean") next.speaks = body.speaks;
    host.saveSettings(next);
    return { ...next, file_in_use: fileOfTheAvatar(), file_is_there: existsSync(fileOfTheAvatar()) };
  });
}
