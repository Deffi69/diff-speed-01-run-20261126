// fast-diff — a faster drop-in for makefun-diff 1.0.0.
//
// The same answer, the same rule, computed with far less work:
//
//   * Lines are interned once per case: each distinct line string becomes a
//     small integer id (one Map shared by both texts), so every line
//     comparison in the search is an integer comparison, never a string one.
//   * The Myers search keeps its furthest-reaching point per diagonal in
//     one flat Int32Array trace, one entry per (depth, diagonal), instead
//     of a linked list of path objects per diagonal per depth. No object
//     is allocated inside the search at all. An entry holds the old lines
//     consumed after that depth on that diagonal, plus one (0 where no
//     path reached). The only out-of-range reads are the deletion source
//     at k = -d and the insertion source at k = +d, whose slots land on a
//     diagonal of the wrong parity and are never written, so they read 0
//     too; a fresh Int32Array reads 0 everywhere, so no fill is needed.
//     The winning path is walked back from the trace.
//   * The search itself is makefun-diff's own: the common prefix, then the
//     common suffix, of the lines left; between them Myers's greedy search
//     from the first lines, keeping on each diagonal the path reaching
//     furthest into the old text and, when a deletion and an insertion
//     reach the same point, the deletion's; never moving past either
//     text's end; no edge diagonal pruned; every run of equal lines
//     followed as far as it goes; the first path to reach both ends is
//     the script. The patch is built from that script exactly as
//     makefun-diff builds it.
//
// Everything here is deterministic: no clock, no environment, no
// randomness, nothing cached from one case to the next (the interning map
// is built fresh inside every run call).

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The kinds of a run of the edit script. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/**
 * A text's lines as integer ids, each with its "\n" (the last one without,
 * when the text does not end in one). The empty text has no lines; "\n"
 * has one, an empty line. `map`/`strs` intern the lines so the two texts
 * of one case share ids; they are built fresh per run call.
 */
function tokenizeIntern(text, map, strs) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const ids = new Int32Array(parts.length);
  let n = 0;
  for (let i = 0; i < last; i++) {
    const s = parts[i] + '\n';
    let id = map.get(s);
    if (id === undefined) {
      id = strs.length;
      map.set(s, id);
      strs.push(s);
    }
    ids[n++] = id;
  }
  const tail = parts[last];
  if (tail !== '') {
    let id = map.get(tail);
    if (id === undefined) {
      id = strs.length;
      map.set(tail, id);
      strs.push(tail);
    }
    ids[n++] = id;
  }
  return ids.subarray(0, n);
}

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a and b are Int32Arrays of line ids, n and m their lengths. The search
 * is Myers's greedy one with makefun-diff's tie-break; the trace it keeps
 * is one flat Int32Array, entry d * d + k + d holding, for depth d and
 * diagonal k, the old lines consumed after following its run of equal
 * lines, plus one (0 where no path reached that diagonal). The path is
 * then walked back from the first (depth, diagonal) that reaches both
 * ends.
 */
function myersRuns(a, b, n, m) {
  // The trace starts sized for depths up to 1024 and grows four times in
  // entries (twice in depth) when the search outgrows it.
  let trace = new Int32Array(1025 * 1025);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  trace[0] = x + 1;
  if (x === n && y === m) return [];

  let depth = -1;
  let kFinal = 0;
  for (let d = 1; d <= n + m; d++) {
    if ((d + 1) * (d + 1) > trace.length) {
      const grown = new Int32Array(trace.length * 4);
      grown.set(trace);
      trace = grown;
    }
    const base = d * d;
    const prevBase = (d - 1) * (d - 1);
    // Diagonal k reads its deletion source at prevBase + k - 2 and its
    // insertion source at prevBase + k (both rising by 2 as k rises by 2).
    let delIdx = prevBase - 2;
    let insIdx = prevBase;
    let done = false;
    for (let k = -d; k <= d; k += 2) {
      const sDel = trace[delIdx];
      const sIns = trace[insIdx];
      delIdx += 2;
      insIdx += 2;
      // The old lines after the deletion are sDel, after the insertion
      // sIns - 1 (each stored value is the consumed count plus one, and
      // 0 is no path). The deletion wins the tie, as makefun-diff has it.
      let xx;
      if (sDel >= 1 && sDel <= n && sDel >= sIns - 1) xx = sDel;
      else if (sIns >= 1 && sIns < m + k + 2) xx = sIns - 1;
      else continue;
      let yy = xx - k;
      while (xx < n && yy < m && a[xx] === b[yy]) {
        xx++;
        yy++;
      }
      trace[base + k + d] = xx + 1;
      // Only the diagonal n - m can stand at both ends.
      if (k === n - m && xx === n) {
        depth = d;
        kFinal = k;
        done = true;
        break;
      }
    }
    if (done) break;
  }
  if (depth < 0) throw new Error('fast-diff: the search ended without reaching both ends');

  // Walk the winning path back: at depth d on diagonal k the d-th edit
  // is the deletion when its candidate reaches at least as far into the
  // old text as the insertion's, else the insertion; the run of equal
  // lines after it is the gap between the edit's end and the path's end.
  const rev = [];
  let d = depth;
  let k = kFinal;
  x = trace[depth * depth + kFinal + depth] - 1;
  while (d > 0) {
    const prevBase = (d - 1) * (d - 1);
    const sDel = trace[prevBase + k + d - 2];
    const sIns = trace[prevBase + k + d];
    let xPrev;
    let kind;
    if (sDel >= 1 && sDel <= n && sDel >= sIns - 1) {
      kind = DELETE;
      xPrev = sDel;
    } else if (sIns >= 1 && sIns < m + k + 2) {
      kind = INSERT;
      xPrev = sIns - 1;
    } else {
      throw new Error('fast-diff: the backtrack lost the path');
    }
    const keep = x - xPrev;
    if (keep > 0) rev.push({ kind: KEEP, count: keep });
    rev.push({ kind, count: 1 });
    if (kind === DELETE) {
      x = xPrev - 1;
      k = k - 1;
    } else {
      x = xPrev;
      k = k + 1;
    }
    d--;
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });

  // The runs in order, with neighbouring runs of one kind joined.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/**
 * make.fun's own patch of a into b, from the runs of the edit script.
 * a and b are the full texts' line ids, n and m their line counts, strs
 * the interned line strings. The change runs: each a stretch of deletions
 * and insertions between two kept lines, at old line o and new line p.
 * A hunk holds every change run with up to 3 kept lines before and after
 * it, and two runs with at most 6 kept lines between them share a hunk.
 */
function buildPatch(a, b, n, m, runs, strs) {
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', strs[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', strs[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', strs[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', strs[a[at]]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const strs = [];
  const a = tokenizeIntern(input.old, map, strs);
  const b = tokenizeIntern(input.new, map, strs);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(
    ...myersRuns(
      a.subarray(prefix, n - suffix),
      b.subarray(prefix, m - suffix),
      n - prefix - suffix,
      m - prefix - suffix,
    ),
  );
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  return buildPatch(a, b, n, m, runs, strs);
}
