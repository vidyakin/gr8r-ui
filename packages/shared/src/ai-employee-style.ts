// Наблюдаемые признаки деловых текстов. Содержимое примеров не включается в инструкцию.
import type { AiEmployeeSampleKind, AiEmployeeStyleProfile } from './schemas/ai-employees';

const STYLE_SECTION = '\n\n---\nStyle inferred from writing samples\n';

export function analyzeContentSamples(samples: readonly { kind: AiEmployeeSampleKind; content: string }[]): AiEmployeeStyleProfile {
  const predominant = (pattern: RegExp) => samples.filter(sample => pattern.test(sample.content)).length * 2 >= samples.length;
  const paragraphs = samples.flatMap(sample => sample.content.trim().split(/\n\s*\n/)).filter(Boolean);
  const sentences = paragraphs.flatMap(paragraph => paragraph.split(/[.!?]+(?=\s|$)|\n+/)).filter(text => text.trim().length > 0);
  const average = (parts: string[], count: (part: string) => number, limit: number) =>
    Math.min(limit, Math.max(1, Math.round(parts.reduce((sum, part) => sum + count(part), 0) / Math.max(1, parts.length))));
  return {
    sampleCount: samples.length,
    sampleKinds: [...new Set(samples.map(sample => sample.kind))],
    sentenceWords: average(sentences, text => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0, 100),
    paragraphLines: average(paragraphs, text => text.split('\n').length, 20),
    headings: predominant(/^\s*(?:#{1,6}\s+|[^.?!\n]{3,64}:\s*$)/m),
    bullets: predominant(/^\s*[-*•]\s+\S/m),
    numberedLists: predominant(/^\s*\d+[.)]\s+\S/m),
    directAddress: predominant(/(?:^|\s)(?:вы|вам|ваш[аи]?|you|your)(?=[\s,.!?]|$)/imu),
    closingActions: predominant(/(?:^|\n)\s*(?:#{1,6}\s*)?(?:следующ[а-яё]+\s+шаг[а-яё]*|дальнейшие действия|next steps|action items)\s*:/imu),
  };
}

export function composeAgentInstruction(systemPrompt: string, style: AiEmployeeStyleProfile) {
  const lines = [
    `Aim for about ${style.sentenceWords} words per sentence and ${style.paragraphLines} lines per paragraph where the format allows.`,
    style.headings ? 'Use short headings to organize sections.' : 'Use headings only if required by the document format.',
    style.bullets ? 'Use bullets for related points.' : 'Use prose for related points.',
    style.numberedLists ? 'Use numbered lists for sequences and procedures.' : '',
    style.directAddress ? 'Address the reader directly when appropriate.' : 'Use an impersonal professional voice.',
    style.closingActions ? 'Close with a section for next steps and owners when known.' : '',
  ].filter(Boolean);
  return systemPrompt.split(STYLE_SECTION, 1)[0] + STYLE_SECTION + lines.map(line => '- ' + line).join('\n');
}
