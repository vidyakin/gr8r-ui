export function TextVersionDiff({ before, after }: { before: string; after: string }) {
  const original = before.split('\n');
  const next = after.split('\n');
  let start = 0;
  const size = Math.min(original.length, next.length);
  while (start < size && original[start] === next[start]) start++;
  let tail = 0;
  while (tail < size - start && original[original.length - tail - 1] === next[next.length - tail - 1]) tail++;
  const commonBefore = original.slice(0, start).join('\n');
  const removed = original.slice(start, original.length - tail).join('\n');
  const added = next.slice(start, next.length - tail).join('\n');
  const commonAfter = tail ? next.slice(-tail).join('\n') : '';
  return (
    <div className="whitespace-pre-wrap break-words">
      {commonBefore && <div>{commonBefore}</div>}
      {removed && <div><del>{removed}</del></div>}
      {added && <div><ins>{added}</ins></div>}
      {commonAfter && <div>{commonAfter}</div>}
    </div>
  );
}
