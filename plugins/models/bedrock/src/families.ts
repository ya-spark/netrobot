import type { Price } from '@netrobot/plugin-sdk';

/** A group of models on Bedrock that work alike. To offer more of them, add one to the list. */
export interface Family {
  /** Which of Amazon's model ids are in it, without a prefix such as "us." */
  ids: RegExp;
  contextTokens(id: string): number;
  /** Nothing if it is not known, so that a price is never guessed. */
  price(id: string, global: boolean): Price | undefined;
  /** The most to write in one answer. Without it, Amazon uses the most the model allows. */
  maxTokens?: number;
  /** Can share its thinking when asked. */
  thinks?(id: string): boolean;
  /** Amazon refuses to stream an answer when the model has tools, so it comes all at once. */
  toolsInOnePiece?: boolean;
  /** The one to start with. */
  suggested?: string;
}

/** US dollars for a million tokens, input and output. Checked in December 2026. */
const claudePrices: Record<string, [number, number]> = {
  'fable-5-2': [8, 40],
  'mythos-5-2': [8, 40],
  'fable-5-1': [10, 50],
  'mythos-5-1': [10, 50],
  'fable-5': [10, 50],
  'opus-5-6': [4, 20],
  'opus-5-5': [4, 20],
  'opus-5': [5, 25],
  'opus-4-8': [5, 25],
  'opus-4-7': [5, 25],
  'opus-4-6': [5, 25],
  'opus-4-5': [5, 25],
  'sonnet-5-6': [2, 10],
  'sonnet-5-5': [2, 10],
  'sonnet-5': [2, 10],
  'sonnet-4-6': [3, 15],
  'sonnet-4-5': [3, 15],
  // For requests of up to 100,000 tokens.
  'haiku-5-5': [0.1, 0.5],
  'haiku-4-5': [1, 5],
};

const llamaPrices: Record<string, [number, number]> = {
  'llama4-maverick-17b': [0.24, 0.97],
  'llama4-scout-17b': [0.17, 0.66],
  'llama3-3-70b': [0.72, 0.72],
  'llama3-1-70b': [0.72, 0.72],
  'llama3-1-8b': [0.22, 0.22],
};

const claude: Family = {
  // Those before Claude 4 have the number first, and are too old to offer.
  ids: /^anthropic\.claude-[a-z]+-\d/,
  contextTokens: (id) =>
    /^anthropic\.claude-[a-z]+-([5-9]|4-[6-9])\b/.test(id) ? 1_000_000 : 200_000,
  price(id, global) {
    const name = id.slice('anthropic.claude-'.length).replace(/(-\d{8})?(-v\d+(:\d+)?)?$/, '');
    const found = claudePrices[name];
    // Staying in one part of the world costs a tenth more.
    const times = global ? 1 : 1.1;
    const round = (dollars: number) => Math.round(dollars * times * 1000) / 1000;
    return found && { input: round(found[0]), output: round(found[1]) };
  },
  maxTokens: 32_000,
  thinks: (id) => /^anthropic\.claude-[a-z]+-[5-9]/.test(id),
  suggested: 'anthropic.claude-sonnet-5-6',
};

const llama: Family = {
  // Llama 3.0 cannot use tools.
  ids: /^meta\.llama(3-\d-|[4-9])/,
  contextTokens: (id) => (id.startsWith('meta.llama3') ? 128_000 : 1_000_000),
  price(id) {
    const found = llamaPrices[id.slice('meta.'.length).replace(/-instruct.*$/, '')];
    return found && { input: found[0], output: found[1] };
  },
  toolsInOnePiece: true,
};

export const families: Family[] = [claude, llama];

/** The family of a model, given its id with or without a prefix such as "us." */
export function familyOf(id: string): Family | undefined {
  return families.find(({ ids }) => ids.test(withoutPlace(id)));
}

export const withoutPlace = (id: string) => id.replace(/^(global|us-gov|apac|[a-z]{2})\./, '');
