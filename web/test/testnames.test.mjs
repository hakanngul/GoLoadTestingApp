// Tests for the area / package / name fields of the editors (src/lib/testGroups.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeName, nameCatalog, nameParts, parseTestName } from '../src/lib/testGroups.ts';

test('nameParts splits the names the migrated tests use', () => {
  assert.deepEqual(nameParts('API · Accounts · Profile · Profile/Get'), { area: 'API', pkg: 'Accounts', name: 'Profile · Profile/Get' });
  assert.deepEqual(nameParts('UI · Billing · Alpha'), { area: 'UI', pkg: 'Billing', name: 'Alpha' });
  assert.deepEqual(nameParts('API · Health'), { area: 'API', pkg: '', name: 'Health' });
  assert.deepEqual(nameParts('new-test'), { area: '', pkg: '', name: 'new-test' });
});

test('composeName builds what the Tests page groups by', () => {
  assert.equal(composeName({ area: 'API', pkg: 'Catalog', name: 'PopularItems' }), 'API · Catalog · PopularItems');
  assert.equal(composeName({ area: 'UI', pkg: '', name: 'Home' }), 'UI · Home');
  assert.equal(composeName({ area: '', pkg: 'ignored', name: ' plain ' }), 'plain');
  assert.equal(composeName({ area: ' API ', pkg: ' Catalog ', name: '  x  ' }), 'API · Catalog · x');
});

test('a field cannot add segments: the separator inside a field becomes a space', () => {
  const n = composeName({ area: 'API', pkg: 'Cas · ino', name: 'a · b' });
  assert.equal(n, 'API · Cas ino · a b');
  assert.deepEqual(parseTestName(n), { area: 'API', pkg: 'Cas ino', rest: 'a b' });
});

test('round trip: compose(parts(name)) keeps single-segment names', () => {
  for (const n of ['API · Catalog · PopularItems', 'UI · Billing · Alpha', 'API · Health', 'plain']) {
    assert.equal(composeName(nameParts(n)), n);
  }
});

test('nameCatalog lists areas (UI, API first) and packages per area', () => {
  const c = nameCatalog(['API · Catalog · a', 'API · Billing · b', 'UI · Catalog · c', 'Finance · Ledger · d', 'plain', 'API · Catalog · e']);
  assert.deepEqual(c.areas, ['UI', 'API', 'Finance']);
  assert.deepEqual(c.packages.API, ['Billing', 'Catalog']);
  assert.deepEqual(c.packages.UI, ['Catalog']);
  assert.deepEqual(c.packages.Finance, ['Ledger']);
});
