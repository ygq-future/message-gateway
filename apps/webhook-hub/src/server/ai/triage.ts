import { extractJsonObject, parseAiPatch } from './parsing';
import { requestChatCompletionDetailed } from './openai-client';
import { truncateForAi } from './text';
import type { AiModule, AiPatch } from './types';

export const TRIAGE_MODULE_ID = 'triage';

export const TRIAGE_SYSTEM_PROMPT = [
  'You are the notification triage module of a personal message gateway.',
  'Return exactly one JSON object and nothing else, with these keys:',
  '{"shouldNotify": boolean, "urgency": "low"|"normal"|"high"|"critical",',
  ' "category": string, "summary": string, "reason": string, "tags": string[]}',
  'shouldNotify=false only for noise that a person does not need to see.',
  'Write summary and reason in the language of the message.',
  'Some values appear as placeholders like {{OTP_ab12cd34}} or {{SECRET_ab12cd34}}.',
  'Copy placeholders verbatim wherever you reference them; never guess, expand, translate,',
  'reformat or reverse-engineer their real values.',
].join(' ');

export function createTriageModule(): AiModule<AiPatch> {
  return {
    id: TRIAGE_MODULE_ID,
    async run(event, ctx): Promise<AiPatch> {
      const combined = [event.title, event.content].filter((part) => part.length > 0).join('\n\n');
      const userPayload = {
        sourceType: event.sourceType,
        sourceKey: event.sourceKey,
        occurredAt: event.occurredAt,
        sender: event.sender,
        text: truncateForAi(combined),
      };
      const result = await requestChatCompletionDetailed({
        provider: ctx.provider,
        fetchImpl: ctx.fetchImpl,
        messages: [
          { role: 'system', content: TRIAGE_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(userPayload) },
        ],
      });
      if (result.usage) ctx.onUsage?.(result.usage);
      return parseAiPatch(extractJsonObject(result.content));
    },
  };
}

export const triageModule = createTriageModule();
