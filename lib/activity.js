// Recent soundboard plays ("who played what") for the stream overlay.
// Held in memory, so they are cleared when the server restarts.
import { randomUUID } from "node:crypto";

export const MAX_EVENTS = 20;

// Names and titles are shown on stream, so keep them to one tidy line.
// Control characters and bidi overrides could otherwise disguise the text.
export function cleanText(raw, max, fallback) {
  const text = String(raw ?? "")
    .replace(/[\p{Cc}‪-‮⁦-⁩]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...text].slice(0, max).join("").trim() || fallback;
}

export function newEvent(who, sound, now = Date.now()) {
  return {
    id: randomUUID(),
    who: cleanText(who, 30, "Someone"),
    sound: cleanText(sound, 60, "a sound"),
    at: now,
  };
}

function memoryStore() {
  let events = [];
  return {
    kind: "memory",
    async add(event) {
      events = [event, ...events].slice(0, MAX_EVENTS);
    },
    async recent() {
      return events;
    },
  };
}

export function createActivityStore() {
  return memoryStore();
}
