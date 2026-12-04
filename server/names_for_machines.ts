// A machine gets a name of three words: a colour, a stone and a kind of machine, such as black-jasper-automaton.
// The name says nothing about the work, because the work on a machine changes: agents use a machine, and a workcell
// can hold more than one repository. No two machines have the same name.
import { randomInt } from "node:crypto";

const COLOURS = ["black", "white", "red", "blue", "green", "grey", "amber", "violet", "crimson", "ivory", "indigo", "scarlet", "silver", "golden", "copper", "ashen", "pale", "dark", "bright", "rust", "teal", "umber", "ochre", "azure"];
const STONES = ["jasper", "onyx", "agate", "garnet", "opal", "topaz", "beryl", "flint", "basalt", "granite", "obsidian", "quartz", "slate", "marble", "jade", "amber", "pyrite", "zircon", "spinel", "feldspar", "gypsum", "shale", "chert", "malachite", "hematite", "olivine", "pumice", "diorite", "gabbro", "tuff"];
const KINDS_OF_MACHINE = ["automaton", "servitor", "engine", "golem", "homunculus", "construct", "apparatus", "mechanism", "contraption", "loom", "forge", "furnace", "turbine", "piston", "gyroscope", "orrery", "astrolabe", "dynamo", "crucible", "anvil", "reactor", "lathe", "press", "relay"];

const one = (words: string[]): string => words[randomInt(words.length)];

/** A name that no machine in `taken` has. */
export function nameForAMachine(taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let tries = 0; tries < 200; tries++) {
    const stone = one(STONES), colour = one(COLOURS.filter((word) => word !== stone));
    const name = `${colour}-${stone}-${one(KINDS_OF_MACHINE)}`;
    if (!used.has(name)) return name;
  }
  // 17,000 names were not enough: add a number.
  for (let n = 2; ; n++) { const name = `${one(COLOURS)}-${one(STONES)}-${one(KINDS_OF_MACHINE)}-${n}`; if (!used.has(name)) return name; }
}
