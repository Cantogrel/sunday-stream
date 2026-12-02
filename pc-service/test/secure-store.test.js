import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Le dossier de données est lu à l'import de paths.js : on le fixe AVANT tout import du service.
const dir = mkdtempSync(join(tmpdir(), 'sunday-secrets-'));
process.env.SUNDAY_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { loadSecrets, saveSecrets } = await import('../src/secureStore.js');

test('secureStore : relecture en cache, copie isolée, invalidation quand le fichier change', async () => {
  await saveSecrets({ a: 1, nested: { b: 2 } });
  const first = await loadSecrets();
  assert.deepEqual(first, { a: 1, nested: { b: 2 } });
  first.nested.b = 99; // modifier la copie reçue ne doit pas abîmer le cache
  assert.deepEqual(await loadSecrets(), { a: 1, nested: { b: 2 } });
  await new Promise((r) => setTimeout(r, 20));
  writeFileSync(join(dir, 'secrets.dat'), 'contenu illisible');
  assert.deepEqual(await loadSecrets(), {}); // fichier changé : relu (illisible, pas de copie de secours)
});
