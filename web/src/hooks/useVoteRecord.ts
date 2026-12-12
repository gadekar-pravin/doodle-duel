import { useCallback, useMemo, useState } from "react";
import {
  getModelCatalogSpec,
  type ModelId,
  type PublicModelInfo,
} from "../../../shared/models";
import type { GameMode } from "../../../shared/tasks";

const VOTES_STORAGE_KEY = "doodle-duel:blind-votes:v1";

export type VoteChoice = ModelId | "tie";

export interface BlindVoteRecord {
  duelId: string;
  prompt: string;
  mode: GameMode;
  winner: VoteChoice;
  participants?: [ModelId, ModelId];
  votedAt: string;
}

export interface VoteTally {
  items: { id: string; label: string; wins: number }[];
  ties: number;
  total: number;
}

function loadVotes(): BlindVoteRecord[] {
  try {
    const raw = localStorage.getItem(VOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BlindVoteRecord[]) : [];
  } catch {
    return [];
  }
}

function saveVotes(votes: BlindVoteRecord[]): void {
  try {
    localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));
  } catch {
    // Ignore storage quota errors
  }
}

/** Saved blind votes (localStorage) plus a per-model win tally. */
export function useVoteRecord(models: readonly PublicModelInfo[]) {
  const [votes, setVotes] = useState<BlindVoteRecord[]>(() => loadVotes());

  const recordVote = useCallback((record: BlindVoteRecord) => {
    setVotes((prev) => {
      const next = [record, ...prev];
      saveVotes(next);
      return next;
    });
  }, []);

  const clearVotes = useCallback(() => {
    setVotes([]);
    saveVotes([]);
  }, []);

  const tally = useMemo<VoteTally>(() => {
    const byModel = new Map<string, number>();
    let ties = 0;
    for (const v of votes) {
      if (v.winner === "tie") {
        ties++;
      } else {
        byModel.set(v.winner, (byModel.get(v.winner) ?? 0) + 1);
      }
    }
    const items = [...byModel.entries()]
      .map(([id, wins]) => ({
        id,
        label:
          models.find((m) => m.id === id)?.displayName ??
          getModelCatalogSpec(id)?.displayName ??
          id,
        wins,
      }))
      .sort((a, b) => b.wins - a.wins);
    return { items, ties, total: votes.length };
  }, [votes, models]);

  return { tally, recordVote, clearVotes };
}
