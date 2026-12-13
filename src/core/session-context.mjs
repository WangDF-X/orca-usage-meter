// A context count is for one model request. A turn groups requests without adding their inputs.
export function createContextTimeline() {
  const turns = new Map();
  let turn;
  let latest = null;
  let compactions = 0;

  return {
    start(id) {
      if (!turns.has(id)) turns.set(id, { number: turns.size + 1, first: null, peak: null, compactions: 0 });
      turn = turns.get(id);
    },
    compact() {
      compactions++;
      if (turn) turn.compactions++;
    },
    request(at, tokens, limit, { grouped = true, estimated = false } = {}) {
      if (!Number.isFinite(at) || !Number.isSafeInteger(tokens) || tokens <= 0) return false;
      latest = { at, tokens, limit: Number.isSafeInteger(limit) && limit > 0 ? limit : null, estimated };
      if (turn && grouped) {
        if (turn.first === null) {
          turn.first = tokens;
          if (estimated) turn.firstEstimated = true;
        }
        if (tokens > (turn.peak ?? 0) || (tokens === turn.peak && !estimated)) {
          turn.peak = tokens;
          if (estimated) turn.peakEstimated = true;
          else delete turn.peakEstimated;
        }
      }
      return true;
    },
    result(composition = null) {
      return latest ? {
        latest,
        composition,
        compactions,
        turns: [...turns.values()].filter(({ peak, compactions }) => peak !== null || compactions > 0),
      } : null;
    },
  };
}

// Largest-remainder split keeps estimated categories equal to the recorded token count.
export function apportion(total, weights) {
  const counts = weights.map(() => 0);
  if (total <= 0 || !weights.length) return counts;
  const sum = weights.reduce((a, w) => a + Math.max(0, w), 0);
  const fractions = [];
  let left = total;
  weights.forEach((weight, i) => {
    const share = sum ? total * Math.max(0, weight) / sum : total / weights.length;
    counts[i] = Math.floor(share);
    left -= counts[i];
    fractions.push([share - counts[i], i]);
  });
  fractions.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let i = 0; i < left; i++) counts[fractions[i][1]]++;
  return counts;
}

// Track only category sizes in the latest prompt. The previous reply enters the next prompt;
// other growth is shared by the visible inputs since that request.
export function createContextComposition() {
  let resident = {};
  let pending = {};
  let previous = null;
  let output = 0;

  function add(bucket, chars) {
    pending[bucket] = (pending[bucket] ?? 0) + chars;
  }

  function request(tokens, reply) {
    if (previous === null) {
      const visible = Math.min(tokens, Math.round(Object.values(pending).reduce((sum, n) => sum + n, 0) / 4));
      resident = { unattributed: tokens - visible };
      distribute(visible, pending);
    } else if (tokens < previous) {
      const old = resident;
      resident = {};
      distribute(tokens, old);
    } else {
      const growth = tokens - previous;
      const replies = Math.min(output, growth);
      resident.replies = (resident.replies ?? 0) + replies;
      distribute(growth - replies, pending);
    }
    previous = tokens;
    output = Number.isFinite(reply) ? Math.max(0, Math.round(reply)) : 0;
    pending = {};
  }

  function distribute(total, sizes) {
    if (!total) return;
    const buckets = Object.keys(sizes);
    if (!buckets.length) {
      resident.unattributed = (resident.unattributed ?? 0) + total;
      return;
    }
    const counts = apportion(total, Object.values(sizes));
    buckets.forEach((bucket, i) => { resident[bucket] = (resident[bucket] ?? 0) + counts[i]; });
  }

  return {
    add, request,
    compact() { previous = null; },
    result: () => Object.fromEntries(Object.entries(resident).filter(([, n]) => n > 0)),
  };
}
