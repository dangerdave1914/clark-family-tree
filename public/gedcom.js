/* Reads a GEDCOM family-tree file (the export format of Ancestry, MyHeritage, Family Tree Maker,
   RootsMagic, Gramps and FamilySearch-certified programs; GEDCOM 5.5.1 and 7) into plain people and couples,
   and works out what to bring into the tree. Runs in the browser; nothing leaves the device until the
   organizer presses Import. Also loads in Node for tests (module.exports). */
(function (root) {
  'use strict';

  function lines(text) {
    text = String(text || '').replace(/^﻿/, '');
    const out = [];
    for (const raw of text.split(/\r\n|\r|\n/)) {
      const m = raw.match(/^\s*(\d+)\s+(?:(@[^@]+@)\s+)?([A-Za-z0-9_]+)(?:\s(.*))?$/);
      if (!m) continue;
      out.push({ level: +m[1], xref: m[2] || null, tag: m[3].toUpperCase(), value: (m[4] || '').trim() });
    }
    return out;
  }

  // Builds a tree of records: [{tag, xref, value, kids:[...]}] with CONT/CONC folded into value.
  function records(text) {
    const top = [], stack = [];
    for (const l of lines(text)) {
      const node = { tag: l.tag, xref: l.xref, value: l.value, kids: [] };
      while (stack.length && stack[stack.length - 1].level >= l.level) stack.pop();
      const parent = stack.length ? stack[stack.length - 1].node : null;
      if (parent && (l.tag === 'CONT' || l.tag === 'CONC')) { parent.value += (l.tag === 'CONT' ? '\n' : '') + l.value; continue; }
      if (parent) parent.kids.push(node); else top.push(node);
      stack.push({ level: l.level, node });
    }
    return top;
  }
  const kid = (n, tag) => n.kids.find((k) => k.tag === tag);
  const kids = (n, tag) => n.kids.filter((k) => k.tag === tag);
  const val = (n, tag) => { const k = n && kid(n, tag); return k ? k.value : ''; };

  // "ABT 1890", "12 MAR 1890", "BET 1880 AND 1885", "1890-03-12" → "1890" or "c. 1890"
  function year(date) {
    const d = String(date || '').toUpperCase();
    const m = d.match(/\b(\d{4})\b/) || d.match(/\b(\d{3})\b/);
    if (!m) return '';
    return /\b(ABT|ABOUT|EST|CAL|BEF|AFT|BET|FROM|TO|C\.?)\b|~/.test(d) ? 'c. ' + m[1] : m[1];
  }
  const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function name(indi) {
    const n = kid(indi, 'NAME');
    const raw = n ? n.value : '';
    let given = n ? val(n, 'GIVN') : '', sur = n ? val(n, 'SURN') : '', suffix = n ? val(n, 'NSFX') : '', nick = n ? val(n, 'NICK') : '';
    const m = raw.match(/^([^/]*)\/([^/]*)\/?(.*)$/);
    if (m) { given = given || m[1]; sur = sur || m[2]; suffix = suffix || m[3]; } else if (!given) given = raw;
    const parts = tidy(given).split(' ').filter(Boolean);
    return { first: parts[0] || '', middle: parts.slice(1).join(' '), last: tidy(sur), suffix: tidy(suffix).replace(/^,\s*/, ''), nick: tidy(nick).replace(/^"|"$/g, '') };
  }

  function parse(text) {
    const recs = records(text);
    const head = recs.find((r) => r.tag === 'HEAD');
    const source = head ? tidy(val(head, 'SOUR') && (val(kid(head, 'SOUR'), 'NAME') || val(head, 'SOUR'))) : '';
    const people = {}, unions = {};
    for (const r of recs) {
      if (r.tag === 'INDI' && r.xref) {
        const nm = name(r), birt = kid(r, 'BIRT') || kid(r, 'CHR') || kid(r, 'BAPM'), deat = kid(r, 'DEAT') || kid(r, 'BURI');
        const notes = [];
        const bp = birt && tidy(val(birt, 'PLAC')), dp = deat && tidy(val(deat, 'PLAC'));
        if (bp) notes.push('Born in ' + bp + '.');
        if (dp) notes.push((kid(r, 'DEAT') ? 'Died in ' : 'Buried in ') + dp + '.');
        const famc = kids(r, 'FAMC').map((k) => ({ id: k.value, pedi: (val(k, 'PEDI') || '').toLowerCase() }));
        const birthFam = famc.find((f) => !f.pedi || f.pedi === 'birth') || famc[0];
        people[r.xref] = {
          id: r.xref, ...nm, sex: (val(r, 'SEX') || '').toUpperCase().slice(0, 1),
          born: birt ? year(val(birt, 'DATE')) : '', died: deat ? year(val(deat, 'DATE')) : '',
          dead: !!kid(r, 'DEAT'),
          notes: notes.join(' '), famc: birthFam ? birthFam.id : null, private: /privacy|confidential/i.test(val(r, 'RESN')),
        };
      }
    }
    for (const r of recs) {
      if (r.tag === 'FAM' && r.xref) {
        const a = val(r, 'HUSB') || null, b = val(r, 'WIFE') || null;
        const marr = kid(r, 'MARR');
        unions[r.xref] = { id: r.xref, a: people[a] ? a : null, b: people[b] ? b : null, married: marr ? year(val(marr, 'DATE')) : '', children: kids(r, 'CHIL').map((k) => k.value).filter((c) => people[c]) };
      }
    }
    // a child listed by a family but pointing nowhere (or the other way round) still belongs to it
    for (const u of Object.values(unions)) for (const c of u.children) if (!people[c].famc) people[c].famc = u.id;
    for (const p of Object.values(people)) if (p.famc && !unions[p.famc]) p.famc = null;
    return { source, people, unions };
  }

  // Blood relatives of one person (every ancestor, and every descendant of those ancestors) plus their partners.
  function relativesOf(g, start) {
    if (!g.people[start]) return new Set();
    const anc = new Set([start]), todo = [start];
    while (todo.length) { const p = g.people[todo.pop()], u = p && p.famc && g.unions[p.famc]; if (!u) continue; for (const x of [u.a, u.b]) if (x && !anc.has(x)) { anc.add(x); todo.push(x); } }
    const famsOf = {}; for (const u of Object.values(g.unions)) for (const x of [u.a, u.b]) if (x) (famsOf[x] = famsOf[x] || []).push(u);
    const blood = new Set(anc), q = [...anc];
    while (q.length) { for (const u of famsOf[q.pop()] || []) for (const c of u.children) if (!blood.has(c)) { blood.add(c); q.push(c); } }
    const keep = new Set(blood);
    for (const id of blood) for (const u of famsOf[id] || []) for (const x of [u.a, u.b]) if (x) keep.add(x);
    return keep;
  }

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  const yr = (s) => { const m = String(s || '').match(/\d{4}/); return m ? +m[0] : null; };
  // People already on the tree who look like the same person: same first and last name, birth years within a year (or one unknown).
  function matches(g, keep, existing) {
    const byName = {};
    for (const [id, p] of Object.entries(existing || {})) { const k = norm(p.first) + '|' + norm(p.last); (byName[k] = byName[k] || []).push(id); }
    const out = {};
    for (const id of keep) {
      const p = g.people[id], k = norm(p.first) + '|' + norm(p.last);
      if (!norm(p.first) || !byName[k]) continue;
      const c = byName[k].filter((e) => { const a = yr(existing[e].born), b = yr(p.born); return a === null || b === null || Math.abs(a - b) <= 1; });
      if (c.length === 1) out[id] = c[0];
    }
    return out;
  }

  // What the server receives: new people, couples, and which file people are already on the tree.
  function plan(g, keep, same) {
    const people = [], unions = [];
    for (const id of keep) {
      if (same[id]) continue;
      const p = g.people[id];
      people.push({ ref: id, first: p.first, middle: p.middle, last: p.last, suffix: p.suffix, nick: p.nick, born: p.born, died: p.died || (p.dead ? '?' : ''), notes: p.notes, parentUnion: p.famc || null });
    }
    for (const u of Object.values(g.unions)) {
      const a = u.a && keep.has(u.a) ? u.a : null, b = u.b && keep.has(u.b) ? u.b : null;
      const kids = u.children.filter((c) => keep.has(c));
      if (!a && !b) continue;
      if (!(a && b) && !kids.length) continue;   // a lone partner with no children says nothing the tree can show
      unions.push({ ref: u.id, a, b, notes: u.married ? 'Married ' + u.married + '.' : '' });
    }
    const unionRefs = new Set(unions.map((u) => u.ref));
    for (const p of people) if (p.parentUnion && !unionRefs.has(p.parentUnion)) p.parentUnion = null;
    const children = [];   // file people already on the tree whose parents arrive with this file
    for (const [ref, existing] of Object.entries(same)) { const f = g.people[ref].famc; if (f && unionRefs.has(f)) children.push({ person: existing, parentUnion: f }); }
    return { people, unions, same, children };
  }

  const api = { parse, relativesOf, matches, plan, year };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Gedcom = api;
})(typeof window !== 'undefined' ? window : globalThis);
