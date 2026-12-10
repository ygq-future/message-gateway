export type ExtractPlaceholders<S extends string> =
  S extends `${string}{${infer Param}}${infer Rest}` ? Param | ExtractPlaceholders<Rest> : never;

/**
 * Compile-time bidirectional key & placeholder parity constraint.
 * Fails TypeScript compilation whenever a key is missing, extra, or has mismatched {placeholders}.
 */
export type VerifyLocaleDict<
  Base extends Record<string, string>,
  Candidate extends Record<keyof Base, string>,
> = {
  readonly [K in keyof Base]: [ExtractPlaceholders<Base[K]>] extends [
    ExtractPlaceholders<Candidate[K]>,
  ]
    ? [ExtractPlaceholders<Candidate[K]>] extends [ExtractPlaceholders<Base[K]>]
      ? Candidate[K]
      : `Mismatched placeholders for key "${K & string}"`
    : `Mismatched placeholders for key "${K & string}"`;
} & {
  readonly [K in Exclude<keyof Candidate, keyof Base>]: never;
};

export function defineDictionary<
  const Zh extends Record<string, string>,
  const En extends Record<keyof Zh, string> & VerifyLocaleDict<Zh, En>,
>(pair: {
  readonly 'zh-CN': Zh;
  readonly 'en-US': En;
}): {
  readonly 'zh-CN': Zh;
  readonly 'en-US': En;
} {
  return pair;
}
