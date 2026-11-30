// Подмножество Markdown для заметок БЗ. Текст модели передаётся как текстовые узлы TipTap.
export function aiArtifactNote(markdown: string) {
  const paragraph = (text: string) => ({
    type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}),
  });
  const blocks: Record<string, unknown>[] = [];
  for (const line of markdown.replaceAll('\r', '').split('\n')) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^(?:([-*+])|(\d+)\.)\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', attrs: { level: heading[1]!.length }, content: [{ type: 'text', text: heading[2] }] });
    } else if (item) {
      const type = item[1] ? 'bulletList' : 'orderedList';
      const previous = blocks.at(-1);
      const listItem = { type: 'listItem', content: [paragraph(item[3]!)] };
      if (previous?.type === type && Array.isArray(previous.content)) previous.content.push(listItem);
      else blocks.push({ type, ...(item[2] ? { attrs: { start: Number(item[2]) || 1 } } : {}), content: [listItem] });
    } else if (line.trim()) {
      blocks.push(paragraph(line));
    }
  }
  return { type: 'doc', content: blocks.length ? blocks : [paragraph('')] };
}
