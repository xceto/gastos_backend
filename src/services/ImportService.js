const Expense = require('../models/Expense');

/** Deduplication tolerance: amounts within ±AMOUNT_TOLERANCE are considered equal. */
const AMOUNT_TOLERANCE = 1;

const STOPWORDS = new Set([
  'de', 'la', 'el', 'en', 'y', 'con', 'por', 'para', 'las', 'los', 'del',
  'compra', 'compras', 'pago', 'pagos', 'cuota', 'cuotas', 'total', 'monto',
  'webpay', 'merpago', 'mercadopago', 'flow', 'transbank', 'tbk', 'khipu',
  'mach', 'tenpo', 'chile', 'santiago', 'providencia', 'condes', 'vitacura',
  'nunoa', 'sucursal', 'local', 'pos', 'cl', 'sa', 'spa', 'ltda',
]);

const IGNORED_LEARNED_CATEGORIES = new Set(['otro', 'otros']);

/**
 * Normalize a description string for keyword extraction:
 * strips installment suffixes, lowercases, removes accents, turns separators into spaces.
 */
function normalizeDesc(s) {
  return (s || '')
    .replace(/\(\d+\/\d+\)\s*Total monto:.*$/i, '')
    .replace(/Total monto:.*$/i, '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // remove accents
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function merchantKey(s) {
  return normalizeDesc(s)
    .split(' ')
    .filter(w => w && !/^\d+$/.test(w))
    .join(' ');
}

/**
 * Extract meaningful keywords (length >= 2, non-numeric, excluding noise stopwords).
 * Falls back to non-numeric tokens if all tokens were stopwords.
 */
function extractKeywords(s) {
  const tokens = normalizeDesc(s)
    .split(/\s+/)
    .filter(w => w.length >= 2 && !/^\d+$/.test(w));
  const meaningful = tokens.filter(w => !STOPWORDS.has(w));
  return meaningful.length > 0 ? meaningful : tokens;
}

/**
 * Given a row description and historical expenses (ordered most recent first),
 * return the best matching learned category, or null if no meaningful match.
 */
function suggestCategory(rowDesc, existingWithCats) {
  const rowNorm = normalizeDesc(rowDesc);
  if (!rowNorm) return null;
  const rowMerchant = merchantKey(rowDesc);

  const candidates = existingWithCats.filter(
    e => e.category && !IGNORED_LEARNED_CATEGORIES.has(e.category.toLowerCase()) && e.description
  );
  if (candidates.length === 0) return null;

  // 1. Exact normalized description match (most recent wins)
  for (const e of candidates) {
    if (normalizeDesc(e.description) === rowNorm) {
      return e.category;
    }
  }

  // 2. Exact merchant signature ignoring trailing/reference numbers (most recent wins)
  if (rowMerchant) {
    for (const e of candidates) {
      if (merchantKey(e.description) === rowMerchant) {
        return e.category;
      }
    }
  }

  // 3. Specificity- and recency-weighted keyword overlap
  const rowKw = extractKeywords(rowDesc);
  if (rowKw.length === 0) return null;

  const scores = {};
  candidates.forEach((e, idx) => {
    const existKw = extractKeywords(e.description);
    if (existKw.length === 0) return;

    const existSet = new Set(existKw);
    const matchedCount = rowKw.filter(k => existSet.has(k)).length;
    if (matchedCount === 0) return;

    const similarity = matchedCount / Math.max(rowKw.length, existKw.length);
    const recencyWeight = 1 / (1 + idx * 0.05);
    scores[e.category] = (scores[e.category] || 0) + similarity * recencyWeight;
  });

  let best = null;
  let bestScore = 0;
  for (const [cat, score] of Object.entries(scores)) {
    if (score > bestScore) { bestScore = score; best = cat; }
  }
  return best;
}

function normalizeDate(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.slice(0, 10);
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
}

class ImportService {
  /**
   * Compare a list of parsed rows against the database using cardinality matching.
   *
   * Each row must have:
   *   { date: 'YYYY-MM-DD', amount: Number, description: String }
   *
   * A row is marked as duplicate only if there is an unconsumed expense in the database
   * with the exact same date, normalized description, and amount (within ±AMOUNT_TOLERANCE).
   *
   * Returns:
   *   {
   *     newExpenses:        [...rows, suggestedCategory?],
   *     possibleDuplicates: [...rows, matchedDate, suggestedCategory?]
   *   }
   */
  async preview(rows, userId) {
    if (!rows || rows.length === 0) return { newExpenses: [], possibleDuplicates: [] };

    // Fetch all expenses for this user ordered most recent first — used for deduplication and category learning.
    const existing = await Expense.findAll({
      where: { user_id: userId },
      attributes: ['amount', 'date', 'description', 'category'],
      order: [['date', 'DESC'], ['created_at', 'DESC'], ['id', 'DESC']],
      raw: true,
    });

    const newExpenses = [];
    const possibleDuplicates = [];

    // Track consumed existing expenses so multiple occurrences of the same transaction
    // on the same date can be accurately matched without false positives.
    const consumedExistingIndices = new Set();

    for (const row of rows) {
      const rowDate = normalizeDate(row.date);
      const rowDescNorm = normalizeDesc(row.description);
      const rowAmount = parseFloat(row.amount);

      let matchedIndex = -1;
      let matchedExpense = null;

      for (let i = 0; i < existing.length; i++) {
        if (consumedExistingIndices.has(i)) continue;

        const e = existing[i];
        const eDate = normalizeDate(e.date);
        const eDescNorm = normalizeDesc(e.description);
        const eAmount = parseFloat(e.amount);

        const isDateMatch = eDate === rowDate;
        const isDescMatch = eDescNorm === rowDescNorm;
        const isAmountMatch = Math.abs(eAmount - rowAmount) <= AMOUNT_TOLERANCE;

        if (isDateMatch && isDescMatch && isAmountMatch) {
          matchedIndex = i;
          matchedExpense = e;
          break;
        }
      }

      const suggested = suggestCategory(row.description, existing);
      const enriched = { ...row, suggestedCategory: suggested };

      if (matchedIndex !== -1) {
        consumedExistingIndices.add(matchedIndex);
        possibleDuplicates.push({ ...enriched, matchedDate: matchedExpense.date });
      } else {
        newExpenses.push(enriched);
      }
    }

    return { newExpenses, possibleDuplicates };
  }
}

module.exports = new ImportService();
