const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const ExpenseService = require('../src/services/ExpenseService');
const SettingsService = require('../src/services/SettingsService');
const PaymentController = require('../src/controllers/PaymentController');
const ExpenseRepository = require('../src/repositories/ExpenseRepository');
const UserRepository = require('../src/repositories/UserRepository');
const MonthlySettingRepository = require('../src/repositories/MonthlySettingRepository');
const DebtPaymentRepository = require('../src/repositories/DebtPaymentRepository');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}

describe('June 2026 global period boundary', () => {
  const restores = [];

  function stub(obj, key, fn) {
    const orig = obj[key];
    obj[key] = fn;
    restores.push(() => { obj[key] = orig; });
  }

  afterEach(() => {
    while (restores.length > 0) restores.pop()();
  });

  it('ExpenseService.getExpenses returns [] for pre-June 2026 months and filters pre-June rows from annual 2026', async () => {
    stub(ExpenseRepository, 'findByBudgetPeriod', async () => {
      throw new Error('Should not query pre-June 2026 month');
    });
    stub(ExpenseRepository, 'findByYear', async () => [
      { id: 1, month: 5, year: 2026, amount: 100 },
      { id: 2, month: 6, year: 2026, amount: 250 },
    ]);

    const may = await ExpenseService.getExpenses(5, 2026, ['u1'], 1);
    assert.deepEqual(may, []);

    const year2026 = await ExpenseService.getExpenses(null, 2026, ['u1'], 1);
    assert.deepEqual(year2026, [{ id: 2, month: 6, year: 2026, amount: 250 }]);
  });

  it('ExpenseService.getSummary returns zeroed summary for pre-June 2026 and counts only Jun-Dec salaries in annual 2026', async () => {
    stub(UserRepository, 'findByIds', async () => [
      { id: 'u1', name: 'Claudio', default_salary: 1000 },
    ]);
    stub(ExpenseRepository, 'findByYear', async () => [
      { id: 1, user_id: 'u1', month: 5, year: 2026, amount: 400, bonus: 0, is_shared: false, is_credit_card: false },
      { id: 2, user_id: 'u1', month: 6, year: 2026, amount: 300, bonus: 0, is_shared: false, is_credit_card: false },
    ]);
    stub(MonthlySettingRepository, 'findByYear', async () => [
      { user_id: 'u1', month: 5, year: 2026, salary: 9999 },
    ]);
    stub(ExpenseRepository, 'findByBudgetPeriod', async () => []);
    stub(MonthlySettingRepository, 'findByMonthAndYear', async () => []);

    const maySummary = await ExpenseService.getSummary(5, 2026, ['u1'], 1);
    assert.equal(maySummary.persons[0].salary, 0);
    assert.equal(maySummary.persons[0].own_expenses, 0);

    const annual2026 = await ExpenseService.getSummary(null, 2026, ['u1'], 1);
    // 7 months (Jun..Dec) * 1000 = 7000, own_expenses only June (300)
    assert.equal(annual2026.persons[0].salary, 7000);
    assert.equal(annual2026.persons[0].own_expenses, 300);
  });

  it('ExpenseService.createExpense and updateExpense reject periods before June 2026 with statusCode 400', async () => {
    stub(UserRepository, 'findById', async () => ({ id: 'u1', cc_closing_day: 20, budget_start_day: 25 }));
    stub(ExpenseRepository, 'findById', async () => ({ id: 10, user_id: 'u1' }));
    stub(ExpenseRepository, 'create', async (d) => d);
    stub(ExpenseRepository, 'update', async (_id, d) => d);

    await assert.rejects(
      () => ExpenseService.createExpense({ user_id: 'u1', amount: 100, category: 'otros', date: '2026-05-15' }, ['u1']),
      (err) => err.statusCode === 400
    );

    await assert.rejects(
      () => ExpenseService.updateExpense(10, { user_id: 'u1', amount: 100, category: 'otros', date: '2026-05-15' }, ['u1']),
      (err) => err.statusCode === 400
    );

    // May 26 with budget_start_day=25 resolves to June 2026 and is allowed
    const allowed = await ExpenseService.createExpense(
      { user_id: 'u1', amount: 100, category: 'otros', date: '2026-05-26' },
      ['u1']
    );
    assert.equal(allowed.month, 6);
    assert.equal(allowed.year, 2026);
  });

  it('PaymentController excludes pre-June 2026 debt/payments and rejects creating pre-June 2026 payments', async () => {
    stub(DebtPaymentRepository, 'findBetweenUsers', async () => [
      { id: 1, from_user_id: 'u2', to_user_id: 'u1', amount: 500, date: '2026-05-10', note: 'old' },
      { id: 2, from_user_id: 'u2', to_user_id: 'u1', amount: 100, date: '2026-06-10', note: 'june' },
    ]);
    stub(ExpenseRepository, 'findAllSharedBetween', async () => [
      { user_id: 'u1', amount: 1000, bonus: 0, own_amount: null, month: 5, year: 2026 },
      { user_id: 'u1', amount: 400, bonus: 0, own_amount: null, month: 6, year: 2026 },
    ]);

    const resGet = makeRes();
    await PaymentController.getPayments({ user: { id: 'u1', partner_id: 'u2', budget_start_day: 1 }, query: {} }, resGet);
    assert.equal(resGet.body.payments.length, 1);
    assert.equal(resGet.body.payments[0].id, 2);
    // Only June shared (400/2 = 200 owed to u1) - payment from u2 (100) = 100
    assert.equal(resGet.body.accumulated_debt, 100);
    assert.equal(resGet.body.breakdown.length, 1);
    assert.equal(resGet.body.breakdown[0].month, 6);

    const resMay = makeRes();
    await PaymentController.getPayments(
      { user: { id: 'u1', partner_id: 'u2', budget_start_day: 1 }, query: { month: '5', year: '2026' } },
      resMay
    );
    assert.deepEqual(resMay.body.payments, []);
    assert.equal(resMay.body.accumulated_debt, 0);

    const resPost = makeRes();
    await PaymentController.createPayment(
      { user: { id: 'u1', partner_id: 'u2', budget_start_day: 1 }, body: { to_user_id: 'u2', amount: 50, date: '2026-05-15' } },
      resPost
    );
    assert.equal(resPost.statusCode, 400);
  });

  it('SettingsService filters pre-June 2026 settings and rejects pre-June 2026 upsertSalary', async () => {
    stub(MonthlySettingRepository, 'findByYear', async () => [
      { user_id: 'u1', month: 5, year: 2026, salary: 1000 },
      { user_id: 'u1', month: 6, year: 2026, salary: 1200 },
    ]);

    const annual = await SettingsService.getSettings(null, 2026, ['u1']);
    assert.equal(annual.length, 1);
    assert.equal(annual[0].month, 6);

    await assert.rejects(
      () => SettingsService.upsertSalary({ user_id: 'u1', month: 5, year: 2026, salary: 1000 }),
      (err) => err.statusCode === 400
    );
  });
});

