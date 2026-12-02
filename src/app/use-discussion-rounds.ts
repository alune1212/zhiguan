import { useEffect, useRef, useState } from "react";

import {
  personaTurnForRound,
  renderPreview,
  synthesisPayload,
  type CitedSpeech,
  type DiscussionRoundInput,
} from "../domain/discussion-payload";
import type { DiscussionRound, StoredSpeech, StoredSynthesis } from "../domain/discussion-store";
import type { Persona } from "../domain/personas";
import { checkSpeech, usableText } from "../domain/speech-check";
import { requestPersona, requestSynthesis, type ConfirmedProvider, type ProviderStatus } from "./discussion-client";

type RoundNumber = DiscussionRoundInput["round"];
type PreviewedInput = DiscussionRoundInput & { readonly providerHost: string };
type RoundSpeech = StoredSpeech | (Omit<StoredSpeech, "status"> & { readonly status: "waiting" });
type RoundSynthesis = StoredSynthesis | (Omit<StoredSynthesis, "status"> & { readonly status: "waiting" });
export interface RoundView {
  readonly speeches: readonly RoundSpeech[];
  readonly synthesis: RoundSynthesis | null;
}

interface ConfirmedRound {
  readonly fingerprint: string;
  readonly input: PreviewedInput;
  readonly view: RoundView;
}

function citedSpeeches(speeches: readonly RoundSpeech[]): CitedSpeech[] {
  return speeches
    .filter((speech) => speech.status === "done" && speech.usableText.trim())
    .map((speech) => ({
      personaId: speech.personaId,
      name: speech.name,
      text: speech.usableText,
    }));
}

async function generateSpeech(
  input: DiscussionRoundInput,
  persona: Persona,
  provider: ConfirmedProvider,
  signal: AbortSignal,
): Promise<StoredSpeech> {
  const turn = personaTurnForRound(input, persona);
  const result = await requestPersona(turn, provider, signal);
  const identity = { personaId: persona.id, name: persona.name };
  if (result === "failed") return { ...identity, status: "failed", usableText: "", sentences: [] };
  const points = result.pushback ? [...result.points, result.pushback] : result.points;
  const sentences = points.flatMap((point) => checkSpeech(point, turn.factCard.citations));
  return { ...identity, status: "done", usableText: usableText(sentences), sentences };
}

export function completedRound(view: RoundView | null): DiscussionRound {
  return {
    speeches: view?.speeches.filter((speech): speech is StoredSpeech => speech.status !== "waiting") ?? [],
    synthesis: view?.synthesis?.status === "waiting" ? null : (view?.synthesis ?? null),
  };
}

export function useDiscussionRounds(
  fingerprint: string,
  providerHost: string | undefined,
  onProviderChanged: (status: ProviderStatus) => void,
) {
  const [rounds, setRounds] = useState<Partial<Record<RoundNumber, ConfirmedRound>>>({});
  const [preview, setPreview] = useState<{ readonly fingerprint: string; readonly input: PreviewedInput; readonly text: string } | null>(
    null,
  );
  const active = useRef<{ controller: AbortController; restore: () => void } | null>(null);
  const first = rounds[1]?.fingerprint === fingerprint ? rounds[1] : null;
  const second = rounds[2]?.fingerprint === fingerprint ? rounds[2] : null;

  useEffect(() => {
    setRounds({});
    setPreview(null);
    // 浏览器可缓存整页；离开时取消后续外发，后退时恢复到上一份已完成的轮次。
    const onPageHide = () => {
      setPreview(null);
      active.current?.controller.abort();
      active.current?.restore();
      active.current = null;
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      active.current?.controller.abort();
      active.current = null;
    };
  }, [fingerprint]);

  function openPreview(input: Omit<DiscussionRoundInput, "validatedSpeeches">) {
    if (!providerHost || (input.round === 2 && !first)) return;
    const snapshot = { ...input, providerHost, validatedSpeeches: input.round === 2 ? citedSpeeches(first?.view.speeches ?? []) : [] };
    setPreview({ fingerprint, input: snapshot, text: renderPreview(snapshot) });
  }

  async function send(input: PreviewedInput, retry?: { readonly id: string; readonly view: RoundView }): Promise<boolean> {
    active.current?.controller.abort();
    const controller = new AbortController();
    const previous = rounds[input.round];
    active.current = {
      controller,
      restore: () => setRounds((current) => ({ ...current, [input.round]: previous })),
    };
    const { signal } = controller;
    const provider: ConfirmedProvider = {
      host: input.providerHost,
      onChange: (status) => {
        controller.abort();
        setPreview(null);
        onProviderChanged(status);
      },
    };
    const enabled = input.personas.filter((persona) => persona.enabled);
    const show = (view: RoundView, settled = false) =>
      setRounds((current) => {
        const next = { ...current, [input.round]: { fingerprint, input, view } };
        const prior = current[2]?.input.validatedSpeeches;
        if (input.round === 1 && settled && prior && JSON.stringify(prior) !== JSON.stringify(citedSpeeches(view.speeches))) {
          delete next[2];
        }
        return next;
      });
    const waiting: readonly RoundSpeech[] = retry
      ? retry.view.speeches.map((speech) => (speech.personaId === retry.id ? { ...speech, status: "waiting" } : speech))
      : enabled.map((persona) => ({ personaId: persona.id, name: persona.name, status: "waiting", usableText: "", sentences: [] }));
    show({ speeches: waiting, synthesis: retry?.view.synthesis ?? null });
    const targets = retry ? enabled.filter((persona) => persona.id === retry.id) : enabled;
    const replies = await Promise.all(targets.map((persona) => generateSpeech(input, persona, provider, signal)));
    if (active.current?.controller !== controller) return false;
    // 主机变更会取消在途请求，已经回到本轮的发言仍可供用户决定。
    if (signal.aborted && replies.every((speech) => speech.status === "failed")) {
      active.current.restore();
      active.current = null;
      return false;
    }
    const speeches = retry ? retry.view.speeches.map((speech) => (speech.personaId === retry.id ? replies[0] : speech)) : replies;
    if (retry && replies[0].status === "failed") {
      active.current = null;
      show({ speeches, synthesis: retry.view.synthesis }, true);
      return true;
    }

    const payload = synthesisPayload(input.card, input.category.trim(), input.reason.trim(), enabled, citedSpeeches(speeches));
    const empty = {
      leaning: null,
      reasons: [],
      risks: [],
      changeConditions: [],
      disagreements: [],
      pushbackMissing: !payload.pushbackAvailable,
    };
    let synthesis: StoredSynthesis = { ...empty, status: "failed" };
    if (payload.speeches.length && !signal.aborted) {
      show({ speeches, synthesis: { ...empty, status: "waiting" } });
      const result = await requestSynthesis(payload, provider, signal);
      if (active.current?.controller !== controller) return false;
      if (result !== "failed") {
        const check = (items: readonly string[]) => items.flatMap((item) => checkSpeech(item, payload.factCard.citations));
        synthesis = {
          status: "done",
          leaning: result.leaning,
          reasons: check(result.reasons),
          risks: check(result.risks),
          changeConditions: check(result.changeConditions),
          disagreements: check(result.disagreements),
          pushbackMissing: !payload.pushbackAvailable,
        };
      }
    }
    active.current = null;
    show({ speeches, synthesis }, true);
    return true;
  }

  async function confirmPreview() {
    if (preview?.fingerprint !== fingerprint) return false;
    setPreview(null);
    return send(preview.input);
  }

  function retryPersona(round: RoundNumber, id: string) {
    const source = round === 1 ? first : second;
    if (!source?.view.speeches.some((speech) => speech.personaId === id && speech.status === "failed")) return;
    if (source.input.providerHost !== providerHost) return openPreview(source.input);
    return send(source.input, { id, view: source.view });
  }

  return {
    round1: first?.view ?? null,
    round2: second?.view ?? null,
    previewText: preview?.fingerprint === fingerprint ? preview.text : null,
    openPreview,
    cancelPreview: () => setPreview(null),
    confirmPreview,
    retryPersona,
  };
}
