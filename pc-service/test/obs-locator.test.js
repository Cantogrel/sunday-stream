import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OBS_REGISTRY_KEY } from '../src/obsLocator.js';

test('la clé de registre d\'OBS garde ses antislashs', () => {
  assert.equal(OBS_REGISTRY_KEY, String.raw`HKLM\SOFTWARE\OBS Studio`);
});
