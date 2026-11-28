// The page in the frame on the Contents tab of an associative memory store. The engine of those stores has a
// visualizer of its own, written as a tab for the Hermes dashboard. This page is the host that the visualizer expects:
// it gives the visualizer React, a function that reads the store through the control plane, and the settings of the
// store. Then it loads the visualizer's script and stylesheet from the control plane and shows it. The address of the
// page keeps the store (?store=) and the visualizer adds its own place in it (?mv=, ?mk=), so Back and Forward work.
import * as React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./theme_tokens.css";
import "./memory_visualizer.css";
import { token } from "./api.ts";
import { THEME_KEY } from "./themes.ts";
import { prepareTheScript, prepareTheStyles } from "./memory_visualizer_words.ts";

const given = new URLSearchParams(window.location.search);
const store = given.get("store") ?? "";
const ofTheStore = `/api/memory-stores/${encodeURIComponent(store)}`;
const root = document.getElementById("root")!;

function say(text: string, bad = false): void {
  root.replaceChildren(Object.assign(document.createElement("div"), { className: `host-says ${bad ? "bad" : ""}`, textContent: text }));
}

/** Ask the control plane. A refusal becomes an Error with the words of the control plane. */
async function ask<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` } });
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : typeof data?.detail === "string" ? data.detail : `The Demiurge answered with the status ${response.status}.`);
  return data as T;
}

/** The visualizer asks for /api/plugins/sophia/<view>. Here that is the view of this one store. */
const ENGINE_PATH = "/api/plugins/sophia";
function fetchJSON(url: string, init?: RequestInit): Promise<unknown> {
  return ask(url.startsWith(ENGINE_PATH) ? `${ofTheStore}/view${url.slice(ENGINE_PATH.length)}` : url, init);
}

const host = window as unknown as Record<string, unknown>;
let Visualizer: React.ComponentType | null = null;
host.__HERMES_PLUGIN_SDK__ = {
  React,
  hooks: { useState: React.useState, useEffect: React.useEffect, useCallback: React.useCallback, useMemo: React.useMemo, useRef: React.useRef, useContext: React.useContext },
  fetchJSON,
  api: {
    getMemoryProviderConfig: () => ask(`${ofTheStore}/settings`),
    updateMemoryProviderConfig: (_name: string, values: Record<string, unknown>) => ask(`${ofTheStore}/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }) }),
  },
};
host.__HERMES_PLUGINS__ = { register: (_name: string, component: React.ComponentType) => { Visualizer = component; } };

// The cockpit changes the theme in its own page. This page gets the change through the storage of the browser.
window.addEventListener("storage", (event) => { if (event.key === THEME_KEY && event.newValue) document.documentElement.dataset.theme = event.newValue; });

async function begin(): Promise<void> {
  if (!store) return say("The address of this page has no memory store.", true);
  say("The Demiurge reads the store.");
  try {
    const [script, styles, about] = await Promise.all([
      ask<{ text: string }>("/api/memory-stores-visualizer/index.js"),
      ask<{ text: string }>("/api/memory-stores-visualizer/style.css"),
      ask<{ store: { name: string } }>(ofTheStore),
    ]);
    document.head.append(Object.assign(document.createElement("style"), { textContent: prepareTheStyles(styles.text) }));
    const prepared = prepareTheScript(script.text, about.store.name);
    if (prepared.notFound.length) console.warn("Shellfiend did not find these words in the visualizer of the engine, so the words of the engine stay:", prepared.notFound);
    new Function(prepared.text)();
    if (!Visualizer) throw new Error("the visualizer of the engine did not start");
    root.replaceChildren();
    createRoot(root).render(React.createElement(Visualizer));
  } catch (error) {
    say(`The Demiurge cannot show this store: ${error instanceof Error ? error.message : String(error)}`, true);
  }
}
void begin();
