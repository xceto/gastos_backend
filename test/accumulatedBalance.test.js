const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const ExpenseService = require('../src/services/ExpenseService');
const UserRepository = require('../src/repositories/UserRepository');
const ExpenseRepository = require('../src/repositories/ExpenseRepository');
const MonthlySettingRepository = require('../src/repositories/MonthlySettingRepository');
const DebtPaymentRepository = require('../src/repositories/DebtPaymentRepository');

function stubRepositories({ users, expenses, settings, payments = [] }) {
  const originals = {
    findByIds: UserRepository.findByIds,
    findAllExpenses: ExpenseRepository.findAll,
    findAllSettings: MonthlySettingRepository.findAll,
    findBetweenUsers: DebtPaymentRepository.findBetweenUsers,
  };

  UserRepository.findByIds = async () => users;
  ExpenseRepository.findAll = async () => expenses;
  MonthlySettingRepository.findAll = async () => settings;
  DebtPaymentRepository.findBetweenUsers = async (_u1, _u2, maxDate) => {
    if (!maxDate) return payments;
    return payments.filter(p => p.date <= maxDate);
  };

  return () => {
    UserRepository.findByIds = originals.findByIds;
    ExpenseRepository.findAll = originals.findAllExpenses;
    MonthlySettingRepository.findAll = originals.findAllSettings;
    DebtPaymentRepository.findBetweenUsers = originals.findBetweenUsers;
  };
}

describe('ExpenseService.getAccumulatedBalance', () => {
  let restore = null;

  afterEach(() => {
    if (restore) {
      restore();
      restore = null;
    }
  });

  it('computes salary minus own and shared fronted expenses up to current month and ignores future CC installments', async () => {
    const now = new Date(2026, 10, 13, 12, 0, 0); // 2026-11-13
    restore = stubRepositories({
      users: [
        { id: 'u1', name: 'Ana', default_salary: 1000, budget_start_day: 1 },
      ],
      expenses: [
        { user_id: 'u1', amount: 200, bonus: 0, date: '2026-10-05', month: 10, year: 2026, is_shared: false, is_credit_card: false },
        { user_id: 'u1', amount: 300, bonus: 50, date: '2026-11-10', month: 11, year: 2026, is_shared: true, is_credit_card: true },
        // Future installment should be ignored
        { user_id: 'u1', amount: 400, bonus: 0, date: '2026-12-10', month: 12, year: 2026, is_shared: false, is_credit_card: true },
      ],
      settings: [
        { user_id: 'u1', month: 10, year: 2026, salary: 1200 },
      ],
    });

    const result = await ExpenseService.getAccumulatedBalance(['u1'], now);
    // Oct: 1200 - 200 = 1000; Nov: 1000 - (300 - 50) = 750 -> total 1750
    assert.deepEqual(result, [
      { user_id: 'u1', name: 'Ana', accumulated_balance: 1750 },
    ]);
  });

  it('includes debt payments received and sent up to today', async () => {
    const now = new Date(2026, 10, 13, 12, 0, 0); // 2026-11-13
    restore = stubRepositories({
      users: [
        { id: 'u1', name: 'Ana', default_salary: 1000, budget_start_day: 1 },
        { id: 'u2', name: 'Luis', default_salary: 1000, budget_start_day: 1 },
      ],
      expenses: [
        { user_id: 'u1', amount: 400, bonus: 0, date: '2026-11-05', month: 11, year: 2026, is_shared: true, is_credit_card: false },
        { user_id: 'u2', amount: 100, bonus: 0, date: '2026-11-06', month: 11, year: 2026, is_shared: false, is_credit_card: false },
      ],
      settings: [],
      payments: [
        { from_user_id: 'u2', to_user_id: 'u1', amount: 150, date: '2026-11-10' },
        { from_user_id: 'u1', to_user_id: 'u2', amount: 25, date: '2026-11-12' },
        // Future payment should be ignored
        { from_user_id: 'u2', to_user_id: 'u1', amount: 500, date: '2026-11-20' },
      ],
    });

    const result = await ExpenseService.getAccumulatedBalance(['u1', 'u2'], now);
    const ana = result.find(r => r.user_id === 'u1');
    const luis = result.find(r => r.user_id === 'u2');
    // Ana: 1000 - 400 + 150 - 25 = 725
    assert.equal(ana.accumulated_balance, 725);
    // Luis: 1000 - 100 - 150 + 25 = 775
    assert.equal(luis.accumulated_balance, 775);
  });

  it('respects budget_start_day for current period and non-CC expense dates while excluding future-dated non-CC expenses', async () => {
    // Today is Nov 26; with budget_start_day=25 we are already in budget period 2026-12.
    const now = new Date(2026, 10, 26, 12, 0, 0); // 2026-11-26
    restore = stubRepositories({
      users: [
        { id: 'u1', name: 'Ana', default_salary: 1000, budget_start_day: 25 },
      ],
      expenses: [
        // Stored month/year might be stale, real date 2026-11-25 belongs to 2026-12 period
        { user_id: 'u1', amount: 120, bonus: 0, date: '2026-11-25', month: 11, year: 2026, is_shared: false, is_credit_card: false },
        // Future-dated non-CC expense inside same budget period should NOT reduce today's wallet
        { user_id: 'u1', amount: 300, bonus: 0, date: '2026-11-28', month: 12, year: 2026, is_shared: false, is_credit_card: false },
      ],
      settings: [
        { user_id: 'u1', month: 12, year: 2026, salary: 1500 },
      ],
    });

    const result = await ExpenseService.getAccumulatedBalance(['u1'], now);
    // Period 2026-12: salary 1500 - expense 120 = 1380
    assert.deepEqual(result, [
      { user_id: 'u1', name: 'Ana', accumulated_balance: 1380 },
    ]);
  });

  it('does not add default_salary for months where only the partner has activity', async () => {
    const now = new Date(2026, 10, 13, 12, 0, 0); // 2026-11-13
    restore = stubRepositories({
      users: [
        { id: 'u1', name: 'Ana', default_salary: 1000, budget_start_day: 1 },
        { id: 'u2', name: 'Luis', default_salary: 2000, budget_start_day: 1 },
      ],
      expenses: [
        // Luis has an expense in 2026-07; Ana has nothing until 2026-11
        { user_id: 'u2', amount: 500, bonus: 0, date: '2026-07-10', month: 7, year: 2026, is_shared: false, is_credit_card: false },
        { user_id: 'u1', amount: 100, bonus: 0, date: '2026-11-05', month: 11, year: 2026, is_shared: false, is_credit_card: false },
      ],
      settings: [],
    });

    const result = await ExpenseService.getAccumulatedBalance(['u1', 'u2'], now);
    const ana = result.find(r => r.user_id === 'u1');
    const luis = result.find(r => r.user_id === 'u2');
    // Ana only active in 2026-11: 1000 - 100 = 900 (NOT 1900!)
    assert.equal(ana.accumulated_balance, 900);
    // Luis active in 2026-07 (2000 - 500 = 1500) and current period 2026-11 (2000) -> 3500
    assert.equal(luis.accumulated_balance, 3500);
  });

  it('only counts periods from June 2026 onward and excludes pre-June 2026 expenses, settings, and payments', async () => {
    const now = new Date(2026, 5, 15, 12, 0, 0); // 2026-06-15
    restore = stubRepositories({
      users: [
        { id: 'u1', name: 'Claudio', default_salary: 1000, budget_start_day: 25 },
        { id: 'u2', name: 'Ana', default_salary: 1000, budget_start_day: 1 },
      ],
      expenses: [
        // Pre-June 2026 (2026-05 period): should be ignored
        { user_id: 'u1', amount: 200, bonus: 0, date: '2026-05-10', month: 5, year: 2026, is_shared: false, is_credit_card: false },
        // May 26 with budget_start_day=25 belongs to 2026-06 period: should be included
        { user_id: 'u1', amount: 300, bonus: 0, date: '2026-05-26', month: 6, year: 2026, is_shared: false, is_credit_card: false },
      ],
      settings: [
        { user_id: 'u1', month: 5, year: 2026, salary: 5000 },
        { user_id: 'u1', month: 6, year: 2026, salary: 1200 },
      ],
      payments: [
        // Pre-June 2026 payment for Claudio (May 10 < May 25): should be ignored
        { from_user_id: 'u2', to_user_id: 'u1', amount: 900, date: '2026-05-10' },
        // May 26 payment falls in Claudio's 2026-06 period: should be included
        { from_user_id: 'u2', to_user_id: 'u1', amount: 150, date: '2026-05-26' },
      ],
    });

    const result = await ExpenseService.getAccumulatedBalance(['u1', 'u2'], now);
    const claudio = result.find(r => r.user_id === 'u1');
    // Only June 2026: salary 1200 - expense 300 + payment 150 = 1050
    assert.equal(claudio.accumulated_balance, 1050);
  });
});

