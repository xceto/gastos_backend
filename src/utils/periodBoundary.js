const MIN_START_YEAR = 2026;
const MIN_START_MONTH = 6;

function toDateStr(value) {
  if (typeof value === 'string') return value.slice(0, 10);
  const d = value instanceof Date ? value : new Date(value);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateParts(value) {
  const str = toDateStr(value);
  const [y, m, d] = str.split('-').map(Number);
  return { year: y, month: m, day: d };
}

function resolveBudgetPeriod({ year, month, day }, budgetStartDay = 1) {
  let budgetMonth = month;
  let budgetYear = year;
  if (budgetStartDay > 1 && day >= budgetStartDay) {
    budgetMonth += 1;
    if (budgetMonth > 12) {
      budgetMonth = 1;
      budgetYear += 1;
    }
  }
  return { year: budgetYear, month: budgetMonth };
}

function isPeriodUpTo(year, month, maxYear, maxMonth) {
  return year < maxYear || (year === maxYear && month <= maxMonth);
}

function isPeriodFrom(year, month, minYear = MIN_START_YEAR, minMonth = MIN_START_MONTH) {
  return year > minYear || (year === minYear && month >= minMonth);
}

function isPeriodInRange(year, month, minYear, minMonth, maxYear, maxMonth) {
  return isPeriodFrom(year, month, minYear, minMonth) && isPeriodUpTo(year, month, maxYear, maxMonth);
}

function createValidationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

module.exports = {
  MIN_START_YEAR,
  MIN_START_MONTH,
  toDateStr,
  parseDateParts,
  resolveBudgetPeriod,
  isPeriodUpTo,
  isPeriodFrom,
  isPeriodInRange,
  createValidationError,
};

