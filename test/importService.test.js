const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const ImportService = require('../src/services/ImportService');
const Expense = require('../src/models/Expense');

describe('ImportService.preview category learning', () => {
  const restores = [];

  function stubExpenseFindAll(rows) {
    const orig = Expense.findAll;
    Expense.findAll = async () => rows;
    restores.push(() => { Expense.findAll = orig; });
  }

  afterEach(() => {
    while (restores.length > 0) restores.pop()();
  });

  it('learns category across punctuation separators like * and / and short brands like KFC/WOM', async () => {
    stubExpenseFindAll([
      { amount: 5500, date: '2026-10-10', description: 'KFC/COSTANERA', category: 'restaurante' },
      { amount: 12000, date: '2026-10-11', description: 'MERPAGO*BARBERIA', category: 'ropa' },
    ]);

    const res = await ImportService.preview(
      [
        { date: '2026-11-05', amount: 6200, description: 'KFC MALL PLAZA' },
        { date: '2026-11-06', amount: 14000, description: 'MERPAGO*BARBERIA 9912' },
      ],
      'u1'
    );

    assert.equal(res.newExpenses[0].suggestedCategory, 'restaurante');
    assert.equal(res.newExpenses[1].suggestedCategory, 'ropa');
  });

  it('prefers the most recent non-otro category over older otro or generic city/gateway words', async () => {
    // Ordered most-recent-first (as returned by findAll order)
    stubExpenseFindAll([
      { amount: 9000, date: '2026-11-01', description: 'COMPRA CAFE CENTRAL SANTIAGO', category: 'restaurante' },
      { amount: 8500, date: '2026-10-01', description: 'COMPRA CAFE CENTRAL SANTIAGO', category: 'otro' },
      { amount: 8000, date: '2026-09-01', description: 'COMPRA CAFE CENTRAL SANTIAGO', category: 'otro' },
      { amount: 25000, date: '2026-10-15', description: 'COMPRA FARMACIA SANTIAGO', category: 'salud' },
      { amount: 26000, date: '2026-10-16', description: 'COMPRA CLINICA SANTIAGO', category: 'salud' },
      { amount: 27000, date: '2026-10-17', description: 'COMPRA OPTICA SANTIAGO', category: 'salud' },
    ]);

    const res = await ImportService.preview(
      [
        { date: '2026-11-10', amount: 9500, description: 'COMPRA CAFE CENTRAL SANTIAGO' },
        { date: '2026-11-11', amount: 15000, description: 'COMPRA COPEC SANTIAGO' },
      ],
      'u1'
    );

    // Exact match uses most recent non-'otro' category ('restaurante'), not older 'otro' votes
    assert.equal(res.newExpenses[0].suggestedCategory, 'restaurante');
    // Generic stopwords ('compra', 'santiago') must not falsely assign 'salud' to 'COMPRA COPEC SANTIAGO'
    assert.equal(res.newExpenses[1].suggestedCategory, null);
  });

  it('still detects possible duplicates by date, amount, and normalized description', async () => {
    stubExpenseFindAll([
      { amount: 15000, date: '2026-11-05', description: 'MERPAGO*PEDIDOSYA', category: 'delivery' },
    ]);

    const res = await ImportService.preview(
      [
        { date: '2026-11-05', amount: 15000, description: 'MERPAGO PEDIDOSYA' },
      ],
      'u1'
    );

    assert.equal(res.newExpenses.length, 0);
    assert.equal(res.possibleDuplicates.length, 1);
    assert.equal(res.possibleDuplicates[0].suggestedCategory, 'delivery');
  });
});

