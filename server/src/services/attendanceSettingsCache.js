const SystemSetting = require('../models/SystemSetting');

const TTL_MS = 5000;
const ATTENDANCE_FIELDS = 'work_start_time work_end_time minor_late_mins medium_late_mins work_hours_per_day default_gps_radius_meters ot_start_time lunch_break_start lunch_break_end';

let cached;

function invalidateAttendanceSettings() {
  cached = undefined;
}

async function readAttendanceSettings() {
  const connection = SystemSetting.db;
  const now = Date.now();
  if (connection.readyState === 1 && cached && cached.client === connection.getClient() && now < cached.expiresAt) {
    return cached.result;
  }

  let query = SystemSetting.findOne({ key: 'global' });
  if (query && typeof query.select === 'function') query = query.select(ATTENDANCE_FIELDS);
  if (query && typeof query.lean === 'function') query = query.lean();
  if (connection.readyState !== 1) return query;

  const entry = {
    client: connection.getClient(),
    expiresAt: now + TTL_MS,
    result: Promise.resolve(query),
  };
  cached = entry;
  try {
    const settings = await entry.result;
    if (!settings && cached === entry) invalidateAttendanceSettings();
    return settings;
  } catch (error) {
    if (cached === entry) invalidateAttendanceSettings();
    throw error;
  }
}

module.exports = { readAttendanceSettings, invalidateAttendanceSettings };
