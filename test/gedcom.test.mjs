import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const G = createRequire(import.meta.url)('../public/gedcom.js');

const FILE = `﻿0 HEAD
1 SOUR Ancestry.com Family Trees
2 NAME Ancestry.com Member Trees
1 GEDC
2 VERS 5.5.1
0 @I1@ INDI
1 NAME Walter James /Hale/ Jr.
1 SEX M
1 BIRT
2 DATE 12 MAR 1950
2 PLAC Gaston, Alabama, USA
1 FAMS @F1@
1 FAMC @F0@
0 @I2@ INDI
1 NAME June /Bell/
2 NICK Junie
1 BIRT
2 DATE ABT 1952
1 DEAT
2 DATE 2019
2 PLAC Birmingham, Jefferson, Alabama, USA
1 FAMS @F1@
0 @I3@ INDI
1 NAME Sophia /Hale/
1 BIRT
2 DATE 1975
1 FAMC @F1@
0 @I4@ INDI
1 NAME Amos /Hale/
1 DEAT Y
1 FAMS @F0@
0 @I5@ INDI
1 NAME Lone /Stranger/
1 FAMS @F9@
0 @I6@ INDI
1 NAME Marcus /Bell/
1 FAMC @F8@
0 @I7@ INDI
1 NAME Pa /Bell/
1 FAMS @F8@
0 @F0@ FAM
1 HUSB @I4@
1 CHIL @I1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 MARR
2 DATE 1974
1 CHIL @I3@
0 @F8@ FAM
1 HUSB @I7@
1 CHIL @I6@
0 @F9@ FAM
1 WIFE @I5@
0 TRLR
`;

test('reads names, years, places and families', () => {
  const g = G.parse(FILE);
  assert.equal(g.source, 'Ancestry.com Member Trees');
  const w = g.people['@I1@'];
  assert.deepEqual([w.first, w.middle, w.last, w.suffix, w.born], ['Walter', 'James', 'Hale', 'Jr.', '1950']);
  assert.match(w.notes, /Born in Gaston/);
  const j = g.people['@I2@'];
  assert.deepEqual([j.nick, j.born, j.died], ['Junie', 'c. 1952', '2019']);
  assert.equal(g.people['@I4@'].dead, true);
  assert.equal(g.people['@I3@'].famc, '@F1@');
  assert.deepEqual(g.unions['@F1@'], { id: '@F1@', a: '@I1@', b: '@I2@', married: '1974', children: ['@I3@'] });
});

test('blood relatives of a person, plus partners, leave strangers out', () => {
  const g = G.parse(FILE);
  const keep = G.relativesOf(g, '@I3@');
  assert.deepEqual([...keep].sort(), ['@I1@', '@I2@', '@I3@', '@I4@']);
});

test('finds people already on the tree and plans the import around them', () => {
  const g = G.parse(FILE);
  const keep = new Set(Object.keys(g.people));
  const same = G.matches(g, keep, { 'p-walter': { first: 'Walter', last: 'Hale', born: '1950' }, 'p-other': { first: 'June', last: 'Bell', born: '1960' } });
  assert.deepEqual(same, { '@I1@': 'p-walter' });
  const plan = G.plan(g, keep, same);
  assert.equal(plan.people.length, 6);
  assert.ok(!plan.people.some((p) => p.ref === '@I1@'));
  assert.equal(plan.people.find((p) => p.ref === '@I4@').died, '?');
  assert.ok(!plan.unions.some((u) => u.ref === '@F9@'), 'a lone partner with no children is dropped');
  assert.deepEqual(plan.children, [{ person: 'p-walter', parentUnion: '@F0@' }]);
});
