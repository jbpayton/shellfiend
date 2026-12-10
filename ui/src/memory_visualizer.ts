// The page in the frame on the Contents tab of an associative memory store. It hosts the view of the store, which is a
// plain script in memory_service/visualizer: this page gives the script React, a function that reads the store
// through the Demiurge, and the settings of the store. Then it loads the script and its stylesheet from the Demiurge
// and shows the view. The address of the page keeps the store (?store=) and the view adds its own place in it
// (?mv=, ?mk=), so Back and Forward work.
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

const fetchJSON = (url: string, init?: RequestInit): Promise<unknown> => ask(url, init);

let View: React.ComponentType | null = null;
const host: Record<string, unknown> = {
  React,
  hooks: { useState: React.useState, useEffect: React.useEffect, useCallback: React.useCallback, useMemo: React.useMemo, useRef: React.useRef, useContext: React.useContext },
  fetchJSON,
  addressOfTheView: `${ofTheStore}/view`,
  nameOfTheStore: "Memory store",
  api: {
    settings: () => ask(`${ofTheStore}/settings`),
    saveSettings: (values: Record<string, unknown>) => ask(`${ofTheStore}/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }) }),
  },
  show: (component: React.ComponentType) => { View = component; },
};
(window as unknown as Record<string, unknown>).__THE_HOST_OF_THE_MEMORY_VIEW__ = host;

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
    document.head.append(Object.assign(document.createElement("style"), { textContent: styles.text }));
    host.nameOfTheStore = about.store.name;
    new Function(script.text)();
    if (!View) throw new Error("the view of the store did not start");
    root.replaceChildren();
    createRoot(root).render(React.createElement(View));
  } catch (error) {
    say(`The Demiurge cannot show this store: ${error instanceof Error ? error.message : String(error)}`, true);
  }
}
void begin();
