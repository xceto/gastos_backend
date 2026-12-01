const MonthlySettingRepository = require('../repositories/MonthlySettingRepository');
const UserRepository = require('../repositories/UserRepository');
const { MIN_START_YEAR, isPeriodFrom, createValidationError } = require('../utils/periodBoundary');

class SettingsService {
  async getSettings(month, year, userIds) {
    const parsedYear = parseInt(year, 10);
    if (month) {
      const parsedMonth = parseInt(month, 10);
      if (!isPeriodFrom(parsedYear, parsedMonth)) return [];
      return MonthlySettingRepository.findByMonthAndYear(parsedMonth, parsedYear, userIds);
    }
    if (parsedYear < MIN_START_YEAR) return [];
    const list = await MonthlySettingRepository.findByYear(parsedYear, userIds);
    return list.filter(s => isPeriodFrom(s.year, s.month));
  }

  async upsertSalary(data) {
    if (!isPeriodFrom(Number(data.year), Number(data.month))) {
      throw createValidationError('No se pueden registrar sueldos anteriores a junio 2026');
    }
    return MonthlySettingRepository.upsert(data);
  }

  async updateUserSettings(id, data) {
    return UserRepository.update(id, data);
  }
}

module.exports = new SettingsService();
