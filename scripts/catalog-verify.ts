/* bun run catalog:verify [id...] — обновляет verified = HEAD в указанных паспортах docs/catalog/*.json (или во всех, если без аргументов). */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './docs-lib';
import { CATALOG_DIR, loadPassports } from './catalog-lib';

const head = git(['rev-parse', '--short=10', 'HEAD']);
if (!head.ok) {
  console.error('Не удалось получить HEAD.');
  process.exit(2);
}

const filter = new Set(process.argv.slice(2));
const entries = loadPassports();
let updated = 0;

for (const { file, data } of entries) {
  if (filter.size && !filter.has(data.id)) continue;
  data.verified = head.out;
  writeFileSync(join(CATALOG_DIR, file), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`  ✓ docs/catalog/${file}: verified = ${head.out}`);
  updated++;
}

if (!updated) {
  console.error('Ни один паспорт не найден.');
  process.exit(1);
}
