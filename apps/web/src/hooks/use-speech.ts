"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Voice in and out with browser APIs only (Chrome works best).
 * - Speech-to-text: Web Speech API (SpeechRecognition), continuous, en-IN.
 * - Text-to-speech: speechSynthesis, spoken one sentence at a time (Chrome cuts off long utterances).
 * - Echo fix: the mic pauses while MetaMate speaks, so it never hears itself.
 */

type RecognitionAlternative = { transcript: string };
type RecognitionResult = ArrayLike<RecognitionAlternative> & { isFinal: boolean };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => Recognition;

function getRecognitionCtor(): RecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const preferences: Array<(v: SpeechSynthesisVoice) => boolean> = [
    (v) => /Google UK English Female/i.test(v.name),
    (v) => v.lang === "en-IN" && /google/i.test(v.name),
    (v) => /Google US English/i.test(v.name),
    (v) => /(Natural|Neural)/i.test(v.name) && v.lang.startsWith("en"),
    (v) => v.lang.startsWith("en-IN"),
    (v) => v.lang.startsWith("en"),
  ];
  for (const matches of preferences) {
    const voice = voices.find(matches);
    if (voice) return voice;
  }
  return null;
}

function splitSentences(text: string) {
  const parts = text.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean);
  return parts && parts.length > 0 ? parts : [text];
}

function safely(fn: () => void) {
  try {
    fn();
  } catch {
    // start() throws if already started; abort/stop can throw if not started. Both are harmless here.
  }
}

/** For useSyncExternalStore: browser capabilities never change while the page is open. */
const noSubscription = () => () => {};

export function useSpeech({ onFinal, lang = "en-IN" }: { onFinal: (text: string) => void; lang?: string }) {
  // Whether this browser has speech recognition: fixed for the page's life, false during the server render.
  const sttSupported = useSyncExternalStore(noSubscription, () => Boolean(getRecognitionCtor()), () => false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [speaking, setSpeaking] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);

  const recRef = useRef<Recognition | null>(null);
  const wantListen = useRef(false); // the user turned the mic on
  const paused = useRef(false); // paused while MetaMate speaks
  const speakToken = useRef(0);
  const onFinalRef = useRef(onFinal);

  useEffect(() => {
    onFinalRef.current = onFinal;
  }, [onFinal]);

  useEffect(() => {
    if ("speechSynthesis" in window) window.speechSynthesis.getVoices(); // loads the voice list early

    const Ctor = getRecognitionCtor();
    if (!Ctor) return;

    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (e) => {
      let pending = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) {
          const clean = text.trim();
          if (clean) onFinalRef.current(clean);
        } else {
          pending += text;
        }
      }
      setInterim(pending);
    };

    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        wantListen.current = false;
        setListening(false);
        setMicError("Microphone blocked. Allow it in the browser's address bar.");
      } else if (e.error === "network") {
        setMicError("Voice input needs internet. Type your question instead.");
      }
    };

    // Chrome ends recognition after silence; restart while the mic should stay on.
    rec.onend = () => {
      setInterim("");
      if (wantListen.current && !paused.current) safely(() => rec.start());
    };

    recRef.current = rec;
    return () => {
      wantListen.current = false;
      rec.onend = null;
      safely(() => rec.abort());
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    };
  }, [lang]);

  const startListening = useCallback(() => {
    setMicError(null);
    wantListen.current = true;
    setListening(true);
    if (!paused.current) safely(() => recRef.current?.start());
  }, []);

  const stopListening = useCallback(() => {
    wantListen.current = false;
    setListening(false);
    setInterim("");
    safely(() => recRef.current?.stop());
  }, []);

  const stopSpeaking = useCallback(() => {
    speakToken.current++;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
    paused.current = false;
    if (wantListen.current) safely(() => recRef.current?.start());
  }, []);

  /** Speaks the text and resolves when done (or interrupted). onPart gets each sentence as it starts, for captions. */
  const speak = useCallback(
    (text: string, onPart?: (part: string) => void) =>
      new Promise<void>((resolve) => {
        if (!("speechSynthesis" in window)) return resolve();
        const synth = window.speechSynthesis;
        const token = ++speakToken.current;

        paused.current = true;
        safely(() => recRef.current?.abort());
        setSpeaking(true);

        const voice = pickVoice();
        const parts = splitSentences(text);
        let index = 0;

        const finish = () => {
          // A newer speak() or stopSpeaking() owns the state now; just let this promise go.
          if (token === speakToken.current) {
            setSpeaking(false);
            paused.current = false;
            if (wantListen.current) safely(() => recRef.current?.start());
          }
          resolve();
        };

        const next = () => {
          if (token !== speakToken.current || index >= parts.length) return finish();
          const part = parts[index++];
          onPart?.(part);
          const utterance = new SpeechSynthesisUtterance(part);
          if (voice) {
            utterance.voice = voice;
            utterance.lang = voice.lang;
          } else {
            utterance.lang = lang;
          }
          utterance.rate = 1.03;
          utterance.onend = next;
          utterance.onerror = next;
          synth.speak(utterance);
        };

        synth.cancel();
        next();
      }),
    [lang],
  );

  return {
    sttSupported,
    listening,
    interim,
    speaking,
    micError,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  };
}
