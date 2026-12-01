const ExpenseRepository = require('../repositories/ExpenseRepository');
const UserRepository = require('../repositories/UserRepository');
const MonthlySettingRepository = require('../repositories/MonthlySettingRepository');
const DebtPaymentRepository = require('../repositories/DebtPaymentRepository');
const {
  MIN_START_YEAR,
  MIN_START_MONTH,
  toDateStr,
  parseDateParts,
  resolveBudgetPeriod,
  isPeriodFrom,
  isPeriodInRange,
  createValidationError,
} = require('../utils/periodBoundary');

class ExpenseService {
  async getExpenses(month, year, userIds, budgetStartDay = 1) {
    const parsedYear = parseInt(year, 10);
    if (month) {
      const parsedMonth = parseInt(month, 10);
      if (!isPeriodFrom(parsedYear, parsedMonth)) return [];
      return ExpenseRepository.findByBudgetPeriod(parsedMonth, parsedYear, budgetStartDay, userIds);
    }
    if (parsedYear < MIN_START_YEAR) return [];
    const list = await ExpenseRepository.findByYear(parsedYear, userIds);
    return list.filter(e => isPeriodFrom(e.year, e.month));
  }

  async createExpense(data, userIds) {
    const { user_id, amount, description, category, is_shared, date, bonus, bonus_user_id, installments_total, is_credit_card, own_amount } = data;

    if (userIds && !userIds.includes(user_id)) {
      throw new Error('No autorizado para crear gastos para este usuario');
    }

    const expDate = date
      ? new Date(date.includes('T') ? date : `${date}T12:00:00`)
      : new Date();
    const totalInst = installments_total ? parseInt(installments_total) : 1;
    const isCC = !!is_credit_card;

    const user = await UserRepository.findById(user_id);
    const ccClosingDay = user?.cc_closing_day ?? 20;
    const budgetStartDay = user?.budget_start_day ?? 1;

    const formattedTotal = new Intl.NumberFormat('es-CL', {
      style: 'currency',
      currency: 'CLP',
    }).format(amount);

    const baseAmount = Math.round(amount / totalInst);
    const firstAmount = baseAmount + (amount - (baseAmount * totalInst));

    const totalBonus = bonus ? parseFloat(bonus) : 0;
    const baseBonus = totalInst > 1 ? Math.round(totalBonus / totalInst) : totalBonus;
    const firstBonus = baseBonus + (totalBonus - (baseBonus * totalInst));

    let firstExpense = null;
    for (let i = 1; i <= totalInst; i++) {
      const baseYear = expDate.getFullYear();
      const baseMonth = expDate.getMonth();
      const baseDay = expDate.getDate();
      
      let instDate = new Date(baseYear, baseMonth + (i - 1), baseDay);
      if (instDate.getDate() !== baseDay) {
        instDate = new Date(baseYear, baseMonth + i, 0);
      }
      
      const calendarMonth = instDate.getMonth() + 1;
      const calendarYear = instDate.getFullYear();
      
      let budgetMonth = calendarMonth;
      let budgetYear = calendarYear;
      
      if (isCC) {
        if (instDate.getDate() > ccClosingDay) {
          budgetMonth = calendarMonth + 1;
        }
      } else {
        if (budgetStartDay > 1 && instDate.getDate() >= budgetStartDay) {
          budgetMonth = calendarMonth + 1;
        }
      }

      if (budgetMonth > 12) {
        budgetMonth = 1;
        budgetYear = calendarYear + 1;
      }

      if (i === 1 && !isPeriodFrom(budgetYear, budgetMonth)) {
        throw createValidationError('No se pueden registrar gastos anteriores a junio 2026');
      }
      
      const baseDesc = description ? description.trim() : '';
      const finalDesc = totalInst > 1
        ? (baseDesc ? `${baseDesc} (${i}/${totalInst}) Total monto: ${formattedTotal}` : `Cuota ${i}/${totalInst} Total monto: ${formattedTotal}`)
        : baseDesc;

      const created = await ExpenseRepository.create({
        user_id,
        amount: i === 1 ? firstAmount : baseAmount,
        description: finalDesc,
        category,
        is_shared: !!is_shared,
        date: instDate,
        month: budgetMonth,
        year: budgetYear,
        bonus: i === 1 ? firstBonus : baseBonus,
        bonus_user_id: bonus_user_id || null,
        is_credit_card: isCC,
        own_amount: is_shared && own_amount != null ? parseFloat(own_amount) / totalInst : null,
      });

      if (i === 1) {
        firstExpense = created;
      }
    }
    return firstExpense;
  }

  async updateExpense(id, data, userIds) {
    const { user_id, amount, description, category, is_shared, date, bonus, bonus_user_id, is_credit_card, own_amount } = data;

    const expense = await ExpenseRepository.findById(id);
    if (!expense) throw new Error('Gasto no encontrado');

    if (userIds && (!userIds.includes(expense.user_id) || !userIds.includes(user_id))) {
      throw new Error('No autorizado para modificar este gasto');
    }

    const expDate = date
      ? new Date(date.includes('T') ? date : `${date}T12:00:00`)
      : new Date();
    const isCC = !!is_credit_card;

    const user = await UserRepository.findById(user_id);
    const ccClosingDay = user?.cc_closing_day ?? 20;
    const budgetStartDay = user?.budget_start_day ?? 1;

    const calendarMonth = expDate.getMonth() + 1;
    const calendarYear = expDate.getFullYear();
    
    let budgetMonth = calendarMonth;
    let budgetYear = calendarYear;
    
    if (isCC) {
      if (expDate.getDate() > ccClosingDay) {
        budgetMonth = calendarMonth + 1;
      }
    } else {
      if (budgetStartDay > 1 && expDate.getDate() >= budgetStartDay) {
        budgetMonth = calendarMonth + 1;
      }
    }

    if (budgetMonth > 12) {
      budgetMonth = 1;
      budgetYear = calendarYear + 1;
    }

    if (!isPeriodFrom(budgetYear, budgetMonth)) {
      throw createValidationError('No se pueden registrar gastos anteriores a junio 2026');
    }

    return ExpenseRepository.update(id, {
      user_id,
      amount,
      description: description ? description.trim() : '',
      category,
      is_shared: !!is_shared,
      date: expDate,
      month: budgetMonth,
      year: budgetYear,
      bonus: bonus || 0,
      bonus_user_id: bonus_user_id || null,
      is_credit_card: isCC,
      own_amount: is_shared && own_amount != null && own_amount !== '' ? parseFloat(own_amount) : null,
    });
  }

  async deleteExpense(id, userIds) {
    const expense = await ExpenseRepository.findById(id);
    if (!expense) throw new Error('Gasto no encontrado');

    if (userIds && !userIds.includes(expense.user_id)) {
      throw new Error('No autorizado para eliminar este gasto');
    }

    return ExpenseRepository.delete(id);
  }

  async getSummary(month, year, userIds, budgetStartDay = 1) {
    const parsedYear = parseInt(year, 10);
    const parsedMonth = month ? parseInt(month, 10) : null;
    const isBeforeStart = parsedYear < MIN_START_YEAR || (parsedMonth !== null && !isPeriodFrom(parsedYear, parsedMonth));

    const [users, rawExpenses, rawSettings] = await Promise.all([
      UserRepository.findByIds(userIds),
      isBeforeStart
        ? Promise.resolve([])
        : (parsedMonth
          ? ExpenseRepository.findByBudgetPeriod(parsedMonth, parsedYear, budgetStartDay, userIds)
          : ExpenseRepository.findByYear(parsedYear, userIds)),
      isBeforeStart
        ? Promise.resolve([])
        : (parsedMonth
          ? MonthlySettingRepository.findByMonthAndYear(parsedMonth, parsedYear, userIds)
          : MonthlySettingRepository.findByYear(parsedYear, userIds))
    ]);

    const expenses = parsedMonth ? rawExpenses : rawExpenses.filter(e => isPeriodFrom(e.year, e.month));
    const settings = parsedMonth ? rawSettings : rawSettings.filter(s => isPeriodFrom(s.year, s.month));

    const totalShared = expenses
      .filter(e => e.is_shared)
      .reduce((sum, e) => sum + (parseFloat(e.amount) - parseFloat(e.bonus || 0)), 0);

    const sharedPerPerson = users.length > 0 ? totalShared / users.length : 0;

    const shared_category_totals = {};
    expenses.filter(e => e.is_shared).forEach(e => {
      shared_category_totals[e.category] = (shared_category_totals[e.category] ?? 0) + parseFloat(e.amount);
    });

    const summary = users.map(user => {
      let salary;
      if (isBeforeStart) {
        salary = 0;
      } else if (parsedMonth) {
        const custom = settings.find(s => s.user_id === user.id);
        salary = custom ? parseFloat(custom.salary) : parseFloat(user.default_salary || 0);
      } else {
        salary = 0;
        const startMonth = parsedYear === MIN_START_YEAR ? MIN_START_MONTH : 1;
        for (let m = startMonth; m <= 12; m++) {
          const custom = settings.find(s => s.user_id === user.id && s.month === m);
          salary += custom ? parseFloat(custom.salary) : parseFloat(user.default_salary || 0);
        }
      }

      const ownExpenses = expenses
        .filter(e => e.user_id === user.id && !e.is_shared)
        .reduce((sum, e) => sum + parseFloat(e.amount), 0);
        
      const sharedPaid = expenses
        .filter(e => e.is_shared)
        .reduce((sum, e) => {
          let val = 0;
          if (e.user_id === user.id) {
            // how much of this shared expense is charged to the payer
            const ownAmt = e.own_amount != null ? parseFloat(e.own_amount) : parseFloat(e.amount) / 2;
            val += parseFloat(e.amount) - parseFloat(e.bonus || 0); // total they fronted
            // but sharedPaid represents only what they actually put in
            // we keep the full fronted amount and adjust sharedPerPerson in balance
          }
          if (e.bonus_user_id === user.id) val -= parseFloat(e.bonus || 0);
          return sum + val;
        }, 0);

      // Effective cost: own expenses + my real share of shared expenses
      const mySharedCost = expenses
        .filter(e => e.is_shared)
        .reduce((sum, e) => {
          let share;
          if (e.own_amount != null) {
            // custom split
            share = e.user_id === user.id
              ? parseFloat(e.own_amount)
              : parseFloat(e.amount) - parseFloat(e.own_amount);
          } else {
            // 50/50 default
            share = (parseFloat(e.amount) - parseFloat(e.bonus || 0)) / 2;
          }
          return sum + share;
        }, 0);

      // sharedPaid = total money user actually fronted for shared expenses
      const sharedFronted = expenses
        .filter(e => e.is_shared && e.user_id === user.id)
        .reduce((sum, e) => sum + parseFloat(e.amount) - parseFloat(e.bonus || 0), 0);

      const sharedDebt = sharedFronted - mySharedCost;
      const effectiveCost = ownExpenses + mySharedCost;
      const balance = salary - effectiveCost;

      const byCategory = {};
      expenses.filter(e => e.user_id === user.id).forEach(e => {
        byCategory[e.category] = (byCategory[e.category] ?? 0) + parseFloat(e.amount);
      });

      // PersonBalance calculations
      let paid_cc = 0;
      let paid_cash = 0;
      expenses.forEach(e => {
        if (e.user_id === user.id) {
          const amt = parseFloat(e.amount || 0);
          if (e.is_credit_card) paid_cc += amt; else paid_cash += amt;
        }
        if (e.bonus_user_id === user.id) {
          const bns = parseFloat(e.bonus || 0);
          if (e.is_credit_card) paid_cc -= bns; else paid_cash -= bns;
        }
      });

      // MyExpensesSection calculations
      const myExpensesList = expenses.filter(e => e.user_id === user.id);
      
      const my_total_amount = myExpensesList.reduce((sum, e) => {
        let val = parseFloat(e.amount);
        if (e.bonus_user_id === user.id) val -= parseFloat(e.bonus || 0);
        return sum + val;
      }, 0);

      const my_own_amount = myExpensesList.filter(e => !e.is_shared).reduce((sum, e) => sum + parseFloat(e.amount), 0);

      const my_shared_amount = myExpensesList.filter(e => e.is_shared).reduce((sum, e) => {
        let val = parseFloat(e.amount);
        if (e.bonus_user_id === user.id) val -= parseFloat(e.bonus || 0);
        return sum + val;
      }, 0);

      const my_category_totals = {};
      myExpensesList.forEach(e => {
        let val = parseFloat(e.amount);
        if (e.bonus_user_id === user.id) val -= parseFloat(e.bonus || 0);
        my_category_totals[e.category] = (my_category_totals[e.category] ?? 0) + val;
      });

      return {
        user_id: user.id,
        name: user.name,
        salary,
        own_expenses: ownExpenses,
        shared_paid: sharedFronted,
        shared_owed: mySharedCost,
        shared_debt: sharedDebt,
        effective_cost: effectiveCost,
        balance,
        by_category: byCategory,
        paid_cc,
        paid_cash,
        my_total_amount,
        my_own_amount,
        my_shared_amount,
        my_category_totals,
      };
    });

    return {
      month: parsedMonth,
      year: parsedYear,
      total_shared: totalShared,
      shared_per_person: sharedPerPerson,
      shared_category_totals,
      persons: summary,
    };
  }
  /**
   * Computes the accumulated wallet balance across all budget periods up to today.
   * accumulated_balance = sum of (salary - own_expenses - shared_fronted) per active user period + payments_received - payments_sent.
   */
  async getAccumulatedBalance(userIds, now = new Date()) {
    const todayStr = toDateStr(now);
    const todayParts = {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
    };

    const [users, allExpenses, allSettings, payments] = await Promise.all([
      UserRepository.findByIds(userIds),
      ExpenseRepository.findAll(userIds),
      MonthlySettingRepository.findAll(userIds),
      userIds.length >= 2
        ? DebtPaymentRepository.findBetweenUsers(userIds[0], userIds[1], todayStr)
        : Promise.resolve([]),
    ]);

    return users.map(user => {
      const budgetStartDay = user.budget_start_day || 1;
      const currentPeriod = resolveBudgetPeriod(todayParts, budgetStartDay);
      if (!isPeriodFrom(currentPeriod.year, currentPeriod.month)) {
        return { user_id: user.id, name: user.name, accumulated_balance: 0 };
      }

      const periodSet = new Set([`${currentPeriod.year}-${currentPeriod.month}`]);

      const userExpenses = [];
      for (const e of allExpenses) {
        if (e.user_id !== user.id) continue;

        let expPeriod = { year: e.year, month: e.month };
        if (!e.is_credit_card && e.date) {
          const expDateStr = toDateStr(e.date);
          if (expDateStr > todayStr) continue;
          expPeriod = resolveBudgetPeriod(parseDateParts(expDateStr), budgetStartDay);
        }

        if (!isPeriodInRange(expPeriod.year, expPeriod.month, MIN_START_YEAR, MIN_START_MONTH, currentPeriod.year, currentPeriod.month)) {
          continue;
        }

        userExpenses.push({ ...e, _budgetYear: expPeriod.year, _budgetMonth: expPeriod.month });
        periodSet.add(`${expPeriod.year}-${expPeriod.month}`);
      }

      const userSettings = allSettings.filter(
        s => s.user_id === user.id && isPeriodInRange(s.year, s.month, MIN_START_YEAR, MIN_START_MONTH, currentPeriod.year, currentPeriod.month)
      );
      userSettings.forEach(s => periodSet.add(`${s.year}-${s.month}`));

      let accumulated = 0;
      for (const key of periodSet) {
        const [yearStr, monthStr] = key.split('-');
        const y = parseInt(yearStr, 10);
        const m = parseInt(monthStr, 10);

        const setting = userSettings.find(s => s.month === m && s.year === y);
        const salary = setting ? parseFloat(setting.salary) : parseFloat(user.default_salary || 0);

        const periodExpenses = userExpenses.filter(e => e._budgetMonth === m && e._budgetYear === y);

        const ownExpenses = periodExpenses
          .filter(e => !e.is_shared)
          .reduce((sum, e) => sum + parseFloat(e.amount), 0);

        // Use actual cash fronted (not theoretical share) so debt owed by partner
        // doesn't inflate the balance — that money isn't in the user's pocket yet.
        const sharedFronted = periodExpenses
          .filter(e => e.is_shared)
          .reduce((sum, e) => sum + parseFloat(e.amount) - parseFloat(e.bonus || 0), 0);

        accumulated += salary - (ownExpenses + sharedFronted);
      }

      for (const p of payments) {
        if (p.date) {
          const payDateStr = toDateStr(p.date);
          if (payDateStr > todayStr) continue;
          const payPeriod = resolveBudgetPeriod(parseDateParts(payDateStr), budgetStartDay);
          if (!isPeriodInRange(payPeriod.year, payPeriod.month, MIN_START_YEAR, MIN_START_MONTH, currentPeriod.year, currentPeriod.month)) {
            continue;
          }
        }
        const amt = parseFloat(p.amount || 0);
        if (p.to_user_id === user.id) accumulated += amt;
        if (p.from_user_id === user.id) accumulated -= amt;
      }

      return { user_id: user.id, name: user.name, accumulated_balance: Math.round(accumulated) };
    });
  }
}

module.exports = new ExpenseService();
